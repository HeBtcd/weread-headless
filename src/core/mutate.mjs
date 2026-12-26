import fs from 'node:fs';
import path from 'node:path';
import { locateExact } from './coindex.mjs';
import { WEREAD_ORIGIN } from './config.mjs';
import { WereadError } from './errors.mjs';
import { extractEncodeIdFromBookInfo } from './gateway.mjs';
import { encodeBookId } from './reader.mjs';

export const IMPORT_ALLOWED_EXTENSIONS = Object.freeze([
  '.epub',
  '.txt',
  '.pdf',
  '.doc',
  '.rtf',
  '.lit',
  '.fb2',
  '.cbr',
  '.cbz',
  '.docx',
  '.mobi',
  '.azw3',
  '.md',
]);

export const IMPORT_TXT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_OTHER_MAX_BYTES = 300 * 1024 * 1024;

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createMutator({ webHttp, clientHttp, reader, browserSession } = {}) {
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
    type = 1,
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
    const plainMarkText = String(markText ?? resolved.markText ?? '');
    const encodedMarkText = Buffer.from(plainMarkText, 'utf8').toString('base64');
    const payload = {
      bookId: String(bookId),
      chapterUid: Number.isNaN(Number(chapterUid)) ? chapterUid : Number(chapterUid),
      range: resolved.range,
      markText: encodedMarkText,
      colorStyle: validColor,
      style: validStyle,
      type: Number(type),
    };
    const res = await webHttp.request('POST', '/web/book/addBookmark', { body: payload });
    return {
      ...res,
      markText: plainMarkText,
      requestBody: payload,
      ...(resolved.match ? { match: resolved.match } : {}),
    };
  }

  async function updateBookmark({
    bookmarkId,
    colorStyle = undefined,
    style = undefined,
  } = {}) {
    requireNonEmptyString(bookmarkId, 'INVALID_BOOKMARK_ID', 'bookmarkId');
    if (colorStyle === undefined && style === undefined) {
      throw new WereadError('INVALID_UPDATE', 'updateBookmark requires colorStyle and/or style');
    }
    const payload = {
      bookmarkId: String(bookmarkId),
      ...(colorStyle !== undefined ? { colorStyle: validateColorStyle(colorStyle) } : {}),
      ...(style !== undefined ? { style: validateUnderlineStyle(style) } : {}),
    };
    const res = await webHttp.request('POST', '/web/book/updateBookmark', { body: payload });
    return { ...res, requestBody: payload };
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
    const res = await webHttp.request('POST', '/mp/shelf/addToShelf', { body: payload });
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

  async function deleteReview({ reviewId } = {}) {
    requireNonEmptyString(reviewId, 'INVALID_REVIEW_ID', 'reviewId');
    const payload = { reviewId: String(reviewId) };
    const res = await webHttp.request('POST', '/web/review/delete', { body: payload });
    return { ...res, requestBody: payload };
  }

  async function importBook({ filePath, timeoutMs = 90000 } = {}) {
    requireNonEmptyString(filePath, 'INVALID_FILE_PATH', 'filePath');
    const resolvedPath = path.resolve(filePath);
    if (!fs.existsSync(resolvedPath)) {
      throw new WereadError('FILE_NOT_FOUND', `File not found: ${resolvedPath}`, {
        details: { filePath: resolvedPath },
      });
    }
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile()) {
      throw new WereadError('FILE_NOT_FOUND', `Path is not a regular file: ${resolvedPath}`, {
        details: { filePath: resolvedPath },
      });
    }
    if (stat.size === 0) {
      throw new WereadError('EMPTY_FILE', `File is empty: ${resolvedPath}`, {
        details: { filePath: resolvedPath },
      });
    }
    const ext = path.extname(resolvedPath).toLowerCase();
    if (!IMPORT_ALLOWED_EXTENSIONS.includes(ext)) {
      throw new WereadError('UNSUPPORTED_FILE_TYPE', `Unsupported file extension: ${ext || '(none)'}`, {
        details: { filePath: resolvedPath, extension: ext, allowed: IMPORT_ALLOWED_EXTENSIONS },
      });
    }
    const maxBytes = ext === '.txt' ? IMPORT_TXT_MAX_BYTES : IMPORT_OTHER_MAX_BYTES;
    if (stat.size > maxBytes) {
      throw new WereadError('FILE_TOO_LARGE', `File exceeds maximum size of ${maxBytes} bytes`, {
        details: { filePath: resolvedPath, size: stat.size, maxBytes },
      });
    }
    if (!browserSession) {
      throw new WereadError('BROWSER_UNAVAILABLE', 'browserSession is required for importBook');
    }

    return browserSession.enqueue(async () => {
      const s = await browserSession.ensureContextUnlocked({ headless: true, ghostMode: true });
      const page = s.page;
      let receivePayload = null;
      let credentialPayload = null;

      const onResponse = async (response) => {
        try {
          const url = response.url();
          if (url.includes('/web/cos/receive')) {
            const json = await response.json();
            receivePayload = json;
          } else if (url.includes('/web/cos/getcredential')) {
            const json = await response.json();
            credentialPayload = json;
          }
        } catch {}
      };

      page.on('response', onResponse);
      try {
        await page.goto(`${WEREAD_ORIGIN}/web/upload`, {
          waitUntil: 'networkidle',
          timeout: Math.min(timeoutMs, 30000),
        });
        const input = page.locator('input.bookUpload_fileSelectPanel_file');
        await input.waitFor({ state: 'attached', timeout: Math.min(timeoutMs, 30000) });
        await input.setInputFiles(resolvedPath);

        const deadline = Date.now() + timeoutMs;
        let ok = false;
        let statusText = '';
        let finished = false;

        while (Date.now() < deadline) {
          if (receivePayload?.bookInfo?.bookId) {
            ok = true;
            statusText = '导入完成';
            finished = true;
            break;
          }

          const receiveErr = receivePayload?.errCode ?? receivePayload?.errcode ?? 0;
          if (receivePayload && receiveErr) {
            ok = false;
            statusText = receivePayload?.errMsg || receivePayload?.errmsg || `errCode ${receiveErr}`;
            finished = true;
            break;
          }

          const credentialErr = credentialPayload?.errCode ?? credentialPayload?.errcode ?? 0;
          if (credentialPayload && credentialErr) {
            ok = false;
            statusText = credentialPayload?.errMsg || credentialPayload?.errmsg || `errCode ${credentialErr}`;
            finished = true;
            break;
          }

          const bodyText = await page.evaluate(() => document.body?.innerText || '');
          if (bodyText.includes('导入完成') || bodyText.includes('上传成功') || bodyText.includes('已存在')) {
            if (!receivePayload) {
              await sleep(500);
            }
            ok = true;
            if (bodyText.includes('导入完成')) statusText = '导入完成';
            else if (bodyText.includes('上传成功')) statusText = '上传成功';
            else statusText = '已存在';
            finished = true;
            break;
          }
          if (bodyText.includes('失败') || bodyText.includes('验证') || bodyText.includes('超出')) {
            ok = false;
            if (bodyText.includes('验证')) statusText = '验证';
            else if (bodyText.includes('超出')) statusText = '超出';
            else statusText = '失败';
            finished = true;
            break;
          }

          await sleep(500);
        }

        if (!finished) {
          throw new WereadError('IMPORT_TIMEOUT', `Book import timed out after ${timeoutMs}ms`, {
            details: { filePath: resolvedPath },
          });
        }

        const bookInfo = receivePayload?.bookInfo || null;
        const bookId = bookInfo?.bookId ? String(bookInfo.bookId) : null;
        const title = bookInfo?.title || path.basename(resolvedPath);
        const encodeId = extractEncodeIdFromBookInfo(bookInfo) || (bookId ? encodeBookId(bookId) : null);

        return {
          ok,
          filePath: resolvedPath,
          bookId,
          encodeId,
          title,
          statusText,
          raw: receivePayload || credentialPayload || null,
        };
      } finally {
        if (typeof page.off === 'function') {
          page.off('response', onResponse);
        } else if (typeof page.removeListener === 'function') {
          page.removeListener('response', onResponse);
        }
      }
    });
  }

  async function archiveBooks({ bookIds, archiveId = 0, name = '' } = {}) {
    if (!clientHttp) {
      throw new WereadError('CLIENT_HTTP_UNAVAILABLE', 'clientHttp is required for archiveBooks');
    }
    const cleaned = normalizeBookIds(bookIds);
    const numArchiveId = Number(archiveId);
    if (!Number.isInteger(numArchiveId) || numArchiveId < 0) {
      throw new WereadError('INVALID_ARCHIVE_ID', 'archiveId must be a non-negative integer', {
        details: { archiveId },
      });
    }
    if (numArchiveId === 0) {
      requireNonEmptyString(name, 'INVALID_ARCHIVE_NAME', 'name');
    }
    const payload = {
      bookIds: cleaned,
      albumIds: [],
      archiveId: numArchiveId,
      name: String(name || ''),
    };
    const res = await clientHttp.request('POST', '/shelf/archive', { body: payload });
    return { ...res, requestBody: payload };
  }

  async function deleteArchive({ archiveId } = {}) {
    if (!clientHttp) {
      throw new WereadError('CLIENT_HTTP_UNAVAILABLE', 'clientHttp is required for deleteArchive');
    }
    const numArchiveId = Number(archiveId);
    if (!Number.isInteger(numArchiveId) || numArchiveId <= 0) {
      throw new WereadError('INVALID_ARCHIVE_ID', 'archiveId must be a positive integer', {
        details: { archiveId },
      });
    }
    if (numArchiveId === 1) {
      throw new WereadError('PROTECTED_ARCHIVE', 'Built-in archiveId 1 cannot be deleted', {
        details: { archiveId: numArchiveId },
      });
    }
    const payload = {
      archiveId: numArchiveId,
      removeBooks: 0,
    };
    const res = await clientHttp.request('POST', '/shelf/deleteArchive', { body: payload });
    return { ...res, requestBody: payload };
  }

  return {
    addBookmark,
    updateBookmark,
    removeBookmark,
    addReview,
    deleteReview,
    listComments,
    addComment,
    addToShelf,
    removeFromShelf,
    importBook,
    archiveBooks,
    deleteArchive,
    updateProgress,
  };
}
