import { WereadError } from './errors.mjs';

const ZERO_WIDTH_CHARS = new Set(['\u200b', '\u200c', '\u200d', '\ufeff']);
const ZERO_WIDTH_RE = /[\u200b\u200c\u200d\ufeff]/g;
const BLOCK_BREAK_RE = /<\/(?:p|div|h[1-6]|li|blockquote|section|article|tr)\s*>|<br\s*\/?>/i;
const SPAN_RE = /<span\b[^>]*\bdata-wr-co\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))[^>]*>([\s\S]*?)<\/span>/gi;
const TAG_RE = /<[^>]*>/g;
const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function isZeroWidth(char) {
  return ZERO_WIDTH_CHARS.has(char);
}

export function stripZeroWidth(text) {
  return String(text ?? '').replace(ZERO_WIDTH_RE, '');
}

export function decodeHtmlEntities(input) {
  return String(input ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : full;
  });
}

export function parseCoIndex(rawHtml) {
  const html = String(rawHtml ?? '');
  const entries = [];
  let spanCount = 0;
  let zeroWidthCount = 0;
  let lastEnd = 0;
  let pendingBreak = false;

  SPAN_RE.lastIndex = 0;
  let match;
  while ((match = SPAN_RE.exec(html)) !== null) {
    const gap = html.slice(lastEnd, match.index);
    if (gap && BLOCK_BREAK_RE.test(gap)) {
      pendingBreak = true;
    }
    lastEnd = SPAN_RE.lastIndex;

    const baseCo = Number(match[1] ?? match[2] ?? match[3]);
    const innerRaw = match[4].replace(TAG_RE, '');
    const decoded = decodeHtmlEntities(innerRaw);
    if (!Number.isFinite(baseCo) || decoded.length === 0) continue;

    spanCount += 1;
    let firstEmitted = false;
    for (let i = 0; i < decoded.length; i += 1) {
      const char = decoded[i];
      const zw = isZeroWidth(char);
      if (zw) zeroWidthCount += 1;
      entries.push({
        co: baseCo + i,
        char,
        zeroWidth: zw,
        breakBefore: !firstEmitted && pendingBreak,
      });
      if (!firstEmitted) {
        firstEmitted = true;
        pendingBreak = false;
      }
    }
  }

  let isMonotonic = true;
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i].co < entries[i - 1].co) {
      isMonotonic = false;
      break;
    }
  }
  const ordered = isMonotonic ? entries : [...entries].sort((a, b) => a.co - b.co);

  const deduped = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const cur = ordered[i];
    const prev = deduped.length > 0 ? deduped[deduped.length - 1] : null;
    if (prev && prev.co === cur.co && prev.char === cur.char) {
      if (cur.breakBefore) prev.breakBefore = true;
      continue;
    }
    deduped.push(cur);
  }

  let visibleText = '';
  let minCo = null;
  let maxCo = null;
  for (const entry of deduped) {
    if (minCo === null || entry.co < minCo) minCo = entry.co;
    if (maxCo === null || entry.co > maxCo) maxCo = entry.co;
    if (entry.zeroWidth) continue;
    if (entry.breakBefore && visibleText.length > 0 && !visibleText.endsWith('\n')) {
      visibleText += '\n';
    }
    visibleText += entry.char;
  }

  return {
    entries: deduped,
    text: visibleText,
    visibleText,
    minCo,
    maxCo,
    spanCount,
    zeroWidthCount,
  };
}

export function buildVisibleIndex(entries) {
  let chars = '';
  const cos = [];
  const rawIndices = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.zeroWidth) continue;
    chars += entry.char;
    cos.push(entry.co);
    rawIndices.push(i);
  }
  return { chars, cos, rawIndices };
}

function buildNormalizedProjection(visibleChars) {
  let normChars = '';
  const normToVisibleIdx = [];
  let inWhitespace = false;
  for (let i = 0; i < visibleChars.length; i += 1) {
    const ch = visibleChars[i];
    if (/\s/.test(ch)) {
      if (!inWhitespace && normChars.length > 0) {
        normChars += ' ';
        normToVisibleIdx.push(i);
      }
      inWhitespace = true;
    } else {
      normChars += ch;
      normToVisibleIdx.push(i);
      inWhitespace = false;
    }
  }
  if (normChars.endsWith(' ')) {
    normChars = normChars.slice(0, -1);
    normToVisibleIdx.pop();
  }
  return { normChars, normToVisibleIdx };
}

function makeMatch(visibleIndex, matchStart, matchEnd, occurrence, contextChars) {
  const startCo = visibleIndex.cos[matchStart];
  const endCo = visibleIndex.cos[matchEnd - 1] + 1;
  const ctxStart = Math.max(0, matchStart - contextChars);
  const ctxEnd = Math.min(visibleIndex.chars.length, matchEnd + contextChars);
  return {
    occurrence,
    range: `${startCo}-${endCo}`,
    startCo,
    endCo,
    matchedText: visibleIndex.chars.slice(matchStart, matchEnd),
    context: visibleIndex.chars.slice(ctxStart, ctxEnd),
  };
}

export function locateAll(coIndex, abstract, { contextChars = 24 } = {}) {
  const cleaned = stripZeroWidth(abstract);
  if (!cleaned || cleaned.trim().length === 0) {
    throw new WereadError('INVALID_ABSTRACT', 'abstract must be a non-empty string');
  }
  const entries = Array.isArray(coIndex?.entries) ? coIndex.entries : [];
  const visible = buildVisibleIndex(entries);

  const exactMatches = [];
  let searchFrom = 0;
  while (searchFrom <= visible.chars.length - cleaned.length) {
    const idx = visible.chars.indexOf(cleaned, searchFrom);
    if (idx === -1) break;
    exactMatches.push(makeMatch(visible, idx, idx + cleaned.length, exactMatches.length + 1, contextChars));
    searchFrom = idx + 1;
  }

  if (exactMatches.length > 0) {
    return {
      abstract: cleaned,
      matchType: 'exact',
      count: exactMatches.length,
      matches: exactMatches,
    };
  }

  const normQuery = cleaned.replace(/\s+/g, ' ').trim();
  const { normChars, normToVisibleIdx } = buildNormalizedProjection(visible.chars);
  const normalizedMatches = [];
  if (normQuery.length > 0 && normChars.length >= normQuery.length) {
    searchFrom = 0;
    while (searchFrom <= normChars.length - normQuery.length) {
      const idx = normChars.indexOf(normQuery, searchFrom);
      if (idx === -1) break;
      const vStart = normToVisibleIdx[idx];
      const vEnd = normToVisibleIdx[idx + normQuery.length - 1] + 1;
      normalizedMatches.push(makeMatch(visible, vStart, vEnd, normalizedMatches.length + 1, contextChars));
      searchFrom = idx + 1;
    }
  }

  return {
    abstract: cleaned,
    matchType: normalizedMatches.length > 0 ? 'normalized' : 'none',
    count: normalizedMatches.length,
    matches: normalizedMatches,
  };
}

export function locateExact(coIndex, abstract, { occurrence = undefined, contextChars = 24 } = {}) {
  const result = locateAll(coIndex, abstract, { contextChars });
  if (result.count === 0) {
    throw new WereadError('ABSTRACT_NOT_FOUND', 'No matching text found in chapter', {
      details: { abstract: result.abstract },
    });
  }
  if (occurrence !== undefined) {
    if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > result.count) {
      throw new WereadError('INVALID_OCCURRENCE', `occurrence must be an integer between 1 and ${result.count}`, {
        details: { occurrence, count: result.count, matches: result.matches },
      });
    }
    return {
      ...result.matches[occurrence - 1],
      matchType: result.matchType,
      totalMatches: result.count,
    };
  }
  if (result.count > 1) {
    throw new WereadError('ABSTRACT_AMBIGUOUS', `Abstract matched ${result.count} locations; pass occurrence or explicit range`, {
      details: { abstract: result.abstract, count: result.count, matchType: result.matchType, matches: result.matches },
    });
  }
  return {
    ...result.matches[0],
    matchType: result.matchType,
    totalMatches: 1,
  };
}
