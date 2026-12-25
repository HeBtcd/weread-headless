import { locateExact } from './coindex.mjs';
import { WereadError } from './errors.mjs';

export const COLOR_STYLES = Object.freeze({
  1: 'red',
  2: 'purple',
  3: 'blue',
  4: 'green',
  5: 'yellow',
});

export const UNDERLINE_STYLES = Object.freeze({
  0: 'line',
  1: 'highlight',
  2: 'wave',
});

const RANGE_RE = /^\d+-\d+$/;

function validateColorStyle(colorStyle) {
  const num = Number(colorStyle);
  if (!Number.isInteger(num) || !Object.prototype.hasOwnProperty.call(COLOR_STYLES, num)) {
    throw new WereadError('INVALID_COLOR_STYLE', 'colorStyle must be an integer between 1 and 5', {
      details: { colorStyle, allowed: COLOR_STYLES },
    });
  }
  return num;
}

function validateUnderlineStyle(style) {
  const num = Number(style);
  if (!Number.isInteger(num) || !Object.prototype.hasOwnProperty.call(UNDERLINE_STYLES, num)) {
    throw new WereadError('INVALID_STYLE', 'style must be an integer between 0 and 2', {
      details: { style, allowed: UNDERLINE_STYLES },
    });
  }
  return num;
}

function requireNonEmptyString(value, code, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new WereadError(code, `${field} must be a non-empty string`);
  }
  return value;
}

function normalizeBookIds(bookIds) {
  const list = Array.isArray(bookIds) ? bookIds : bookIds ? [bookIds] : [];
  const cleaned = list.map((id) => String(id).trim()).filter(Boolean);
  if (cleaned.length === 0) {
    throw new WereadError('INVALID_BOOK_IDS', 'bookIds must contain at least one bookId');
  }
  return cleaned;
}

async function resolveRange({
  range,
  abstract,
  occurrence,
  bookId,
  encodeId,
  chapterUid,
  chapterTitle,
  reader,
}) {
  if (range !== undefined && range !== null && range !== '') {
    const str = String(range);
    if (!RANGE_RE.test(str)) {
      throw new WereadError('INVALID_RANGE', 'range must match "<start>-<end>"', {
        details: { range: str },
      });
    }
    return {
      range: str,
      markText: typeof abstract === 'string' ? abstract : '',
    };
  }
  requireNonEmptyString(abstract, 'INVALID_ABSTRACT', 'abstract');
  if (!bookId && !encodeId) {
    throw new WereadError('MISSING_BOOK_ID', 'bookId or encodeId is required when resolving range from abstract');
  }
  if (chapterUid === undefined && !chapterTitle) {
    throw new WereadError('MISSING_CHAPTER', 'chapterUid or chapterTitle is required when resolving range from abstract');
  }
  if (!reader) {
    throw new WereadError('READER_UNAVAILABLE', 'reader is required to resolve range from abstract');
  }
  const cacheBookId = bookId ? String(bookId) : String(encodeId);
  const cacheChapterUid = chapterUid !== undefined && chapterUid !== null ? String(chapterUid) : 'current';
  let hit = reader.readCachedChapter(cacheBookId, cacheChapterUid);
  if (!hit) {
    await reader.readChapter({ bookId, encodeId, chapterUid, chapterTitle });
    hit = reader.readCachedChapter(cacheBookId, cacheChapterUid);
  }
  const match = locateExact(hit.record.coIndex, abstract, { occurrence });
  return {
    range: match.range,
    markText: match.matchedText,
    match,
  };
}

export function createMutator({ webHttp, reader } = {}) {
  async function addBookmark({
    bookId,
    encodeId,
    chapterUid,
    chapterTitle,
    range,
    abstract,
    occurrence,
    markText,
    colorStyle = 4,
    style = 1,
  } = {}) {
    requireNonEmptyString(String(bookId ?? ''), 'MISSING_BOOK_ID', 'bookId');
    if (chapterUid === undefined || chapterUid === null || String(chapterUid) === '') {
      throw new WereadError('MISSING_CHAPTER_UID', 'chapterUid is required');
    }
    const validColor = validateColorStyle(colorStyle);
    const validStyle = validateUnderlineStyle(style);
    const resolved = await resolveRange({
      range,
      abstract: abstract ?? markText,
      occurrence,
      bookId,
      encodeId,
      chapterUid,
      chapterTitle,
      reader,
    });
    const payload = {
      bookId: String(bookId),
      chapterUid: Number.isNaN(Number(chapterUid)) ? chapterUid : Number(chapterUid),
      range: resolved.range,
      markText: markText ?? resolved.markText,
      colorStyle: validColor,
      style: validStyle,
    };
    const res = await webHttp.request('POST', '/web/book/addBookmark', { body: payload });
    return { ...res, requestBody: payload, ...(resolved.match ? { match: resolved.match } : {}) };
  }

  async function updateBookmark({
    bookId,
    encodeId,
    chapterUid,
    chapterTitle,
    range,
    abstract,
    occurrence,
    markText,
    colorStyle = 4,
    style = 1,
  } = {}) {
    requireNonEmptyString(String(bookId ?? ''), 'MISSING_BOOK_ID', 'bookId');
    if (chapterUid === undefined || chapterUid === null || String(chapterUid) === '') {
      throw new WereadError('MISSING_CHAPTER_UID', 'chapterUid is required');
    }
    const validColor = validateColorStyle(colorStyle);
    const validStyle = validateUnderlineStyle(style);
    const resolved = await resolveRange({
      range,
      abstract: abstract ?? markText,
      occurrence,
      bookId,
      encodeId,
      chapterUid,
      chapterTitle,
      reader,
    });
    const payload = {
      bookId: String(bookId),
      chapterUid: Number.isNaN(Number(chapterUid)) ? chapterUid : Number(chapterUid),
      range: resolved.range,
      markText: markText ?? resolved.markText,
      colorStyle: validColor,
      style: validStyle,
    };
    const res = await webHttp.request('POST', '/web/book/updateBookmark', { body: payload });
    return { ...res, requestBody: payload, ...(resolved.match ? { match: resolved.match } : {}) };
  }

  async function removeBookmark({ bookmarkId } = {}) {
    requireNonEmptyString(bookmarkId, 'INVALID_BOOKMARK_ID', 'bookmarkId');
    const payload = { bookmarkId: String(bookmarkId) };
    const res = await webHttp.request('POST', '/web/book/removeBookmark', { body: payload });
    return { ...res, requestBody: payload };
  }

  async function addReview({
    bookId,
    encodeId,
    chapterUid,
    chapterTitle,
    content,
    abstract,
    range,
    occurrence,
    type = 1,
    isPrivate = 1,
  } = {}) {
    requireNonEmptyString(String(bookId ?? ''), 'MISSING_BOOK_ID', 'bookId');
    if (chapterUid === undefined || chapterUid === null || String(chapterUid) === '') {
      throw new WereadError('MISSING_CHAPTER_UID', 'chapterUid is required');
    }
    requireNonEmptyString(content, 'INVALID_CONTENT', 'content');

    let resolvedRange = '0-0';
    let resolvedAbstract = '';
    let match;
    if ((range !== undefined && range !== null && range !== '') || (typeof abstract === 'string' && abstract.length > 0)) {
      const resolved = await resolveRange({
        range,
        abstract,
        occurrence,
        bookId,
        encodeId,
        chapterUid,
        chapterTitle,
        reader,
      });
      resolvedRange = resolved.range;
      resolvedAbstract = typeof abstract === 'string' && abstract.length > 0 ? abstract : resolved.markText;
      match = resolved.match;
    }

    const payload = {
      bookId: String(bookId),
      chapterUid: Number.isNaN(Number(chapterUid)) ? chapterUid : Number(chapterUid),
      content,
      type: Number(type),
      isPrivate: Number(isPrivate),
      abstract: resolvedAbstract,
      range: resolvedRange,
    };
    const res = await webHttp.request('POST', '/web/review/add', { body: payload });
    return { ...res, requestBody: payload, ...(match ? { match } : {}) };
  }

  async function listComments({ reviewId, maxIdx = 0, count = 100, isExpandAll = true } = {}) {
    requireNonEmptyString(reviewId, 'INVALID_REVIEW_ID', 'reviewId');
    return webHttp.request('GET', '/web/review/commentloadmore', {
      query: {
        reviewId: String(reviewId),
        maxIdx,
        count,
        isExpandAll,
      },
    });
  }

  async function addComment({ reviewId, content, commentId = undefined } = {}) {
    requireNonEmptyString(reviewId, 'INVALID_REVIEW_ID', 'reviewId');
    requireNonEmptyString(content, 'INVALID_CONTENT', 'content');
    const payload = {
      reviewId: String(reviewId),
      content,
      ...(commentId !== undefined && commentId !== null && commentId !== '' ? { commentId: String(commentId) } : {}),
    };
    const res = await webHttp.request('POST', '/web/review/comment', { body: payload });
    return { ...res, requestBody: payload };
  }

  async function addToShelf({ bookIds } = {}) {
    const payload = { bookIds: normalizeBookIds(bookIds) };
    const res = await webHttp.request('POST', '/web/shelf/addToShelf', { body: payload });
    return { ...res, requestBody: payload };
  }

  async function removeFromShelf({ bookIds } = {}) {
    const payload = { bookIds: normalizeBookIds(bookIds) };
    const res = await webHttp.request('POST', '/web/shelf/removeFromShelf', { body: payload });
    return { ...res, requestBody: payload };
  }

  async function updateProgress({
    bookId,
    chapterUid,
    chapterOffset = 0,
    readingTime = 0,
    allowProgressWrite = false,
  } = {}) {
    if (allowProgressWrite !== true) {
      throw new WereadError(
        'GHOST_MODE_GUARD',
        'updateProgress is blocked by Ghost Mode; pass allowProgressWrite: true to write reading progress',
      );
    }
    requireNonEmptyString(String(bookId ?? ''), 'MISSING_BOOK_ID', 'bookId');
    if (chapterUid === undefined || chapterUid === null || String(chapterUid) === '') {
      throw new WereadError('MISSING_CHAPTER_UID', 'chapterUid is required');
    }
    const payload = {
      bookId: String(bookId),
      chapterUid: Number.isNaN(Number(chapterUid)) ? chapterUid : Number(chapterUid),
      chapterOffset: Number(chapterOffset) || 0,
      readingTime: Number(readingTime) || 0,
    };
    const res = await webHttp.request('POST', '/web/book/read', { body: payload });
    return { ...res, requestBody: payload };
  }

  return {
    addBookmark,
    updateBookmark,
    removeBookmark,
    addReview,
    listComments,
    addComment,
    addToShelf,
    removeFromShelf,
    updateProgress,
  };
}
