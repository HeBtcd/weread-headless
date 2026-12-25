import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseCoIndex, locateAll } from './coindex.mjs';
import { WEREAD_ORIGIN, readJsonIfExists, writeJsonAtomic } from './config.mjs';
import { WereadError } from './errors.mjs';

function sanitizeId(value) {
  return String(value ?? '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function encodeBookId(bookId) {
  const str = String(bookId);
  const md5 = crypto.createHash('md5').update(str).digest('hex');
  let result = md5.slice(0, 3);
  let tag;
  let chunks;
  if (/^\d+$/.test(str)) {
    tag = '3';
    chunks = [];
    for (let i = 0; i < str.length; i += 9) {
      chunks.push(Number(str.slice(i, i + 9)).toString(16));
    }
  } else {
    tag = '4';
    let hex = '';
    for (let i = 0; i < str.length; i += 1) {
      hex += str.charCodeAt(i).toString(16);
    }
    chunks = [hex];
  }
  result += `${tag}2${md5.slice(-2)}`;
  for (let i = 0; i < chunks.length; i += 1) {
    const sub = chunks[i];
    result += sub.length.toString(16).padStart(2, '0') + sub;
    if (i < chunks.length - 1) result += 'g';
  }
  if (result.length < 20) {
    result += md5.slice(0, 20 - result.length);
  }
  result += crypto.createHash('md5').update(result).digest('hex').slice(0, 3);
  return result;
}

function normalizeTitle(title) {
  return String(title ?? '')
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function selectBestCapture(caps, { navigated = false, urlBeforeClick = '', currentUrl = '' } = {}) {
  const list = Array.isArray(caps) ? caps.filter((c) => c && typeof c.html === 'string' && c.html.length > 0) : [];
  if (list.length === 0) return null;

  const filterByUrl = Boolean(navigated && currentUrl && urlBeforeClick && currentUrl !== urlBeforeClick);
  const eligible = filterByUrl ? list.filter((c) => c.url === currentUrl) : list;
  if (eligible.length === 0) return null;

  let best = null;
  for (const capture of eligible) {
    const coSpanCount = (capture.html.match(/data-wr-co\s*=/gi) || []).length;
    const htmlLen = capture.html.length;
    const ts = Number(capture.ts) || 0;
    if (
      !best ||
      coSpanCount > best.coSpanCount ||
      (coSpanCount === best.coSpanCount && htmlLen > best.htmlLen) ||
      (coSpanCount === best.coSpanCount && htmlLen === best.htmlLen && ts > best.ts)
    ) {
      best = { capture, coSpanCount, htmlLen, ts };
    }
  }
  return best ? { capture: best.capture, coSpanCount: best.coSpanCount } : null;
}

function findChapterTitleInInfo(chapterInfoRaw, chapterUid) {
  const target = String(chapterUid);
  const sources = [
    chapterInfoRaw?.data,
    chapterInfoRaw?.updated,
    chapterInfoRaw?.chapters,
    Array.isArray(chapterInfoRaw) ? chapterInfoRaw : null,
  ];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      for (const item of src) {
        if (!item || typeof item !== 'object') continue;
        if (String(item.chapterUid ?? item.uid ?? '') === target && item.title) {
          return String(item.title);
        }
        if (Array.isArray(item.updated)) {
          for (const ch of item.updated) {
            if (ch && String(ch.chapterUid ?? ch.uid ?? '') === target && ch.title) {
              return String(ch.title);
            }
          }
        }
      }
    }
  }
  return null;
}

export function createReader({ paths, gateway, webHttp, browserSession } = {}) {
  function getChapterCachePath(bookId, chapterUid) {
    return path.join(paths.chaptersDir, `${sanitizeId(bookId)}_${sanitizeId(chapterUid)}.json`);
  }

  function loadBookMap() {
    const map = readJsonIfExists(paths.bookMapFile, {});
    return map && typeof map === 'object' ? map : {};
  }

  function saveBookMap(map) {
    writeJsonAtomic(paths.bookMapFile, map);
  }

  async function resolveEncodeId({ bookId, encodeId } = {}) {
    if (encodeId) {
      if (bookId) {
        const map = loadBookMap();
        if (map[bookId] !== encodeId) {
          map[bookId] = encodeId;
          saveBookMap(map);
        }
      }
      return String(encodeId);
    }
    if (!bookId) {
      throw new WereadError('MISSING_BOOK_ID', 'Either bookId or encodeId is required');
    }
    const map = loadBookMap();
    if (map[bookId]) return String(map[bookId]);

    const encoded = encodeBookId(bookId);
    map[bookId] = encoded;
    saveBookMap(map);
    return encoded;
  }

  async function resolveChapterTitle({ bookId, chapterUid, chapterTitle }) {
    if (chapterTitle) return String(chapterTitle);
    if (!bookId || chapterUid === undefined || chapterUid === null) return null;
    if (webHttp) {
      try {
        const res = await webHttp.request('POST', '/web/book/chapterInfos', {
          body: { bookIds: [String(bookId)], synckeys: [0], teenmode: 0 },
        });
        const title = findChapterTitleInInfo(res.raw, chapterUid);
        if (title) return title;
      } catch {}
    }
    if (gateway) {
      try {
        const res = await gateway.call('/book/chapterinfo', { bookIds: String(bookId), bookId: String(bookId) });
        return findChapterTitleInInfo(res.raw, chapterUid);
      } catch {
        return null;
      }
    }
    return null;
  }

  function formatChapterResponse(record, { cached, cachePath, offset = 0, limit = 12000, includeCoIndex = false, includeRawHtml = false }) {
    const fullText = record.text ?? record.coIndex?.text ?? '';
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(1, Number(limit) || 12000);
    const slice = fullText.slice(safeOffset, safeOffset + safeLimit);
    const hasMore = safeOffset + slice.length < fullText.length;
    const coIndex = record.coIndex || {};
    return {
      ok: true,
      bookId: record.bookId,
      encodeId: record.encodeId,
      chapterUid: record.chapterUid,
      chapterTitle: record.chapterTitle,
      cached,
      cachePath,
      resourceUri: `weread://chapter/${encodeURIComponent(String(record.bookId))}/${encodeURIComponent(String(record.chapterUid))}`,
      capturedAt: record.capturedAt,
      totalChars: fullText.length,
      offset: safeOffset,
      limit: safeLimit,
      hasMore,
      text: slice,
      stats: {
        spanCount: coIndex.spanCount ?? 0,
        zeroWidthCount: coIndex.zeroWidthCount ?? 0,
        minCo: coIndex.minCo ?? null,
        maxCo: coIndex.maxCo ?? null,
        entryCount: Array.isArray(coIndex.entries) ? coIndex.entries.length : 0,
      },
      ...(includeCoIndex ? { coIndex: record.coIndex } : {}),
      ...(includeRawHtml ? { rawHtml: record.rawHtml } : {}),
    };
  }

  function readCachedChapter(bookId, chapterUid) {
    const cachePath = getChapterCachePath(bookId, chapterUid);
    const record = readJsonIfExists(cachePath, null);
    return record ? { record, cachePath } : null;
  }

  async function captureChapterRecord({
    bookId,
    encodeId,
    chapterUid,
    chapterTitle,
    ghostMode = true,
    timeoutMs = 20000,
    settleMs = 1200,
  }) {
    const resolvedEncodeId = await resolveEncodeId({ bookId, encodeId });
    const resolvedBookId = bookId ? String(bookId) : resolvedEncodeId;
    const resolvedTitle = await resolveChapterTitle({ bookId: resolvedBookId, chapterUid, chapterTitle });
    const resolvedChapterUid = chapterUid !== undefined && chapterUid !== null ? String(chapterUid) : 'current';
    const targetUrl = `${WEREAD_ORIGIN}/web/reader/${encodeURIComponent(resolvedEncodeId)}`;

    return browserSession.enqueue(async () => {
      const s = await browserSession.ensureContextUnlocked({ headless: true, ghostMode });
      const page = s.page;

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });

      let navigated = false;
      let urlBeforeClick = '';

      if (resolvedTitle) {
        const catalogBtn = page.locator('.readerControls_item.catalog').first();
        await catalogBtn.waitFor({ state: 'visible', timeout: timeoutMs });
        await catalogBtn.click();

        const items = page.locator('li.readerCatalog_list_item');
        await items.first().waitFor({ state: 'visible', timeout: timeoutMs });

        const targetTrim = resolvedTitle.trim();
        const targetNorm = normalizeTitle(resolvedTitle);
        const texts = await items.allInnerTexts();
        let matchIdx = texts.findIndex((t) => String(t || '').trim() === targetTrim);
        if (matchIdx === -1) {
          matchIdx = texts.findIndex((t) => normalizeTitle(t) === targetNorm);
        }
        if (matchIdx === -1) {
          matchIdx = texts.findIndex((t) => normalizeTitle(t).includes(targetNorm) || targetNorm.includes(normalizeTitle(t)));
        }
        if (matchIdx === -1) {
          throw new WereadError('CHAPTER_NOT_FOUND', `Chapter "${resolvedTitle}" not found in catalog`, {
            details: { resolvedTitle, catalogCount: texts.length, sample: texts.slice(0, 20) },
          });
        }

        urlBeforeClick = page.url();
        await page.evaluate(() => {
          window.__weread_caps = [];
        });
        await items.nth(matchIdx).click();
        navigated = true;

        const navWaitEnd = Date.now() + Math.min(3000, timeoutMs);
        while (Date.now() < navWaitEnd) {
          if (page.url() !== urlBeforeClick) break;
          await sleep(150);
        }
      }

      const deadline = Date.now() + timeoutMs;
      let best = null;
      let lastCapCount = -1;
      let lastBestKey = '';
      let lastChangeAt = Date.now();

      while (Date.now() < deadline) {
        const snap = await page.evaluate(() => ({
          currentUrl: String(location.href),
          caps: Array.isArray(window.__weread_caps) ? window.__weread_caps : [],
        }));
        const candidate = selectBestCapture(snap.caps, {
          navigated,
          urlBeforeClick,
          currentUrl: snap.currentUrl,
        });
        const bestKey = candidate
          ? `${candidate.capture.url}|${candidate.coSpanCount}|${candidate.capture.html.length}|${candidate.capture.ts}`
          : '';
        if (snap.caps.length !== lastCapCount || bestKey !== lastBestKey) {
          lastCapCount = snap.caps.length;
          lastBestKey = bestKey;
          lastChangeAt = Date.now();
          best = candidate;
        }
        if (best && best.coSpanCount > 0 && Date.now() - lastChangeAt >= settleMs) {
          break;
        }
        await sleep(250);
      }

      const capture = best?.capture ?? null;
      if (!capture || !capture.html) {
        throw new WereadError('CHAPTER_CAPTURE_TIMEOUT', `No preRenderContent HTML captured within ${timeoutMs}ms`, {
          details: { targetUrl, chapterUid: resolvedChapterUid, chapterTitle: resolvedTitle },
        });
      }

      const coIndex = parseCoIndex(capture.html);
      const record = {
        bookId: resolvedBookId,
        encodeId: resolvedEncodeId,
        chapterUid: resolvedChapterUid,
        chapterTitle: resolvedTitle || null,
        capturedAt: new Date(capture.ts || Date.now()).toISOString(),
        url: capture.url || page.url(),
        rawHtml: capture.html,
        coIndex,
        text: coIndex.text,
      };
      const cachePath = getChapterCachePath(resolvedBookId, resolvedChapterUid);
      writeJsonAtomic(cachePath, record);
      return { record, cachePath };
    });
  }

  async function readChapter({
    bookId,
    encodeId,
    chapterUid,
    chapterTitle,
    refresh = false,
    ghostMode = true,
    offset = 0,
    limit = 12000,
    includeCoIndex = false,
    includeRawHtml = false,
    timeoutMs = 20000,
  } = {}) {
    const cacheBookId = bookId ? String(bookId) : encodeId ? String(encodeId) : '';
    const cacheChapterUid = chapterUid !== undefined && chapterUid !== null ? String(chapterUid) : 'current';
    if (!cacheBookId) {
      throw new WereadError('MISSING_BOOK_ID', 'Either bookId or encodeId is required');
    }

    if (!refresh) {
      const hit = readCachedChapter(cacheBookId, cacheChapterUid);
      if (hit) {
        return formatChapterResponse(hit.record, {
          cached: true,
          cachePath: hit.cachePath,
          offset,
          limit,
          includeCoIndex,
          includeRawHtml,
        });
      }
    }

    const { record, cachePath } = await captureChapterRecord({
      bookId,
      encodeId,
      chapterUid: cacheChapterUid,
      chapterTitle,
      ghostMode,
      timeoutMs,
    });
    return formatChapterResponse(record, {
      cached: false,
      cachePath,
      offset,
      limit,
      includeCoIndex,
      includeRawHtml,
    });
  }

  async function locate({
    bookId,
    encodeId,
    chapterUid,
    chapterTitle,
    abstract,
    refresh = false,
    contextChars = 24,
    ghostMode = true,
    timeoutMs = 20000,
  } = {}) {
    const cacheBookId = bookId ? String(bookId) : encodeId ? String(encodeId) : '';
    const cacheChapterUid = chapterUid !== undefined && chapterUid !== null ? String(chapterUid) : 'current';
    if (!cacheBookId) {
      throw new WereadError('MISSING_BOOK_ID', 'Either bookId or encodeId is required');
    }
    let hit = !refresh ? readCachedChapter(cacheBookId, cacheChapterUid) : null;
    if (!hit) {
      hit = await captureChapterRecord({
        bookId,
        encodeId,
        chapterUid: cacheChapterUid,
        chapterTitle,
        ghostMode,
        timeoutMs,
      });
    }
    const located = locateAll(hit.record.coIndex, abstract, { contextChars });
    return {
      ok: true,
      bookId: hit.record.bookId,
      chapterUid: hit.record.chapterUid,
      chapterTitle: hit.record.chapterTitle,
      cachePath: hit.cachePath,
      ...located,
    };
  }

  function listCache() {
    if (!fs.existsSync(paths.chaptersDir)) {
      return { ok: true, count: 0, entries: [] };
    }
    const files = fs.readdirSync(paths.chaptersDir).filter((f) => f.endsWith('.json')).sort();
    const entries = files.map((file) => {
      const fullPath = path.join(paths.chaptersDir, file);
      const stat = fs.statSync(fullPath);
      const data = readJsonIfExists(fullPath, {});
      return {
        file,
        path: fullPath,
        bookId: data?.bookId ?? null,
        chapterUid: data?.chapterUid ?? null,
        chapterTitle: data?.chapterTitle ?? null,
        capturedAt: data?.capturedAt ?? null,
        totalChars: typeof data?.text === 'string' ? data.text.length : 0,
        bytes: stat.size,
      };
    });
    return { ok: true, count: entries.length, entries };
  }

  function clearCache({ bookId = undefined, chapterUid = undefined } = {}) {
    if (!fs.existsSync(paths.chaptersDir)) {
      return { ok: true, removed: 0 };
    }
    if (bookId && chapterUid !== undefined) {
      const target = getChapterCachePath(bookId, chapterUid);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
        return { ok: true, removed: 1 };
      }
      return { ok: true, removed: 0 };
    }
    const files = fs.readdirSync(paths.chaptersDir).filter((f) => f.endsWith('.json'));
    let removed = 0;
    const prefix = bookId ? `${sanitizeId(bookId)}_` : null;
    for (const file of files) {
      if (prefix && !file.startsWith(prefix)) continue;
      fs.unlinkSync(path.join(paths.chaptersDir, file));
      removed += 1;
    }
    return { ok: true, removed };
  }

  return {
    resolveEncodeId,
    getChapterCachePath,
    readCachedChapter,
    readChapter,
    locate,
    listCache,
    clearCache,
  };
}
