import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseCoIndex } from '../src/core/coindex.mjs';
import { DEFAULT_UA, createConfigStore, resolvePaths, writeJsonAtomic } from '../src/core/config.mjs';
import { createMutator } from '../src/core/mutate.mjs';
import { createReader } from '../src/core/reader.mjs';
import { createWebHttpClient } from '../src/core/web-http.mjs';

function seedState(stateFile, skey) {
  writeJsonAtomic(stateFile, {
    cookies: [
      { name: 'wr_vid', value: '123456', domain: '.weread.qq.com', path: '/', expires: -1 },
      { name: 'wr_skey', value: skey, domain: '.weread.qq.com', path: '/', expires: -1 },
    ],
  });
}

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'weread-http-test-'));
}

test('web-http sends fixed UA, refreshes cookies once on -2012, and retries', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    seedState(paths.stateFile, 'stale-skey');

    let refreshCount = 0;
    const requests = [];
    const browserSession = {
      async refreshSkey() {
        refreshCount += 1;
        seedState(paths.stateFile, 'fresh-skey');
        return { ok: true };
      },
    };
    const webHttp = createWebHttpClient({
      paths,
      configStore,
      browserSession,
      fetchImpl: async (url, init) => {
        requests.push({ url, headers: init.headers });
        if (init.headers.Cookie.includes('stale-skey')) {
          return new Response(JSON.stringify({ errCode: -2012, errMsg: 'login timeout' }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: 1, saved: true }), { status: 200 });
      },
    });

    const res = await webHttp.request('POST', '/web/review/add', { body: { content: 'hi' } });
    assert.equal(res.ok, true);
    assert.equal(res.refreshed, true);
    assert.equal(refreshCount, 1);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].headers['User-Agent'], DEFAULT_UA);
    assert.equal(requests[1].headers['User-Agent'], DEFAULT_UA);
    assert.ok(requests[1].headers.Cookie.includes('wr_skey=fresh-skey'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('web-http stops after one refresh and throws SESSION_EXPIRED on repeated -2012', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    seedState(paths.stateFile, 'still-bad');

    let refreshCount = 0;
    const browserSession = {
      async refreshSkey() {
        refreshCount += 1;
        return { ok: true };
      },
    };
    const webHttp = createWebHttpClient({
      paths,
      configStore,
      browserSession,
      fetchImpl: async () => new Response(JSON.stringify({ errCode: -2012 }), { status: 200 }),
    });

    await assert.rejects(
      () => webHttp.request('GET', '/web/shelf/sync'),
      (err) => err.code === 'SESSION_EXPIRED',
    );
    assert.equal(refreshCount, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('mutate validates bookmark styles, ghost mode guard, and ambiguous abstracts', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const calls = [];
    const webHttp = {
      async request(method, endpoint, opts) {
        calls.push({ method, endpoint, opts });
        return { ok: true, status: 200, method, url: `https://weread.qq.com${endpoint}`, raw: { ok: 1 } };
      },
    };
    const reader = createReader({ paths });
    const html = '<p><span data-wr-co="0">重复句子和重复句子</span></p>';
    const coIndex = parseCoIndex(html);
    writeJsonAtomic(reader.getChapterCachePath('b1', '1'), {
      bookId: 'b1',
      encodeId: 'enc1',
      chapterUid: '1',
      chapterTitle: '第一章',
      capturedAt: new Date().toISOString(),
      rawHtml: html,
      coIndex,
      text: coIndex.text,
    });

    const mutate = createMutator({ webHttp, reader });

    await assert.rejects(
      () => mutate.addBookmark({ bookId: 'b1', chapterUid: 1, range: '0-2', colorStyle: 0, style: 1 }),
      (err) => err.code === 'INVALID_COLOR_STYLE',
    );
    await assert.rejects(
      () => mutate.addBookmark({ bookId: 'b1', chapterUid: 1, range: '0-2', colorStyle: 6, style: 1 }),
      (err) => err.code === 'INVALID_COLOR_STYLE',
    );
    await assert.rejects(
      () => mutate.addBookmark({ bookId: 'b1', chapterUid: 1, range: '0-2', colorStyle: 4, style: 3 }),
      (err) => err.code === 'INVALID_STYLE',
    );
    await assert.rejects(
      () => mutate.updateProgress({ bookId: 'b1', chapterUid: 1, chapterOffset: 10 }),
      (err) => err.code === 'GHOST_MODE_GUARD',
    );
    await assert.rejects(
      () => mutate.addReview({ bookId: 'b1', chapterUid: 1, content: 'note', abstract: '重复句子' }),
      (err) => err.code === 'ABSTRACT_AMBIGUOUS',
    );
    assert.equal(calls.length, 0);

    await mutate.addReview({ bookId: 'b1', chapterUid: 1, content: 'chapter note' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.body.range, '0-0');
    assert.equal(calls[0].opts.body.abstract, '');

    await mutate.updateProgress({ bookId: 'b1', chapterUid: 1, chapterOffset: 10, allowProgressWrite: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].endpoint, '/web/book/read');

    await mutate.addBookmark({ bookId: 'b1', chapterUid: 1, range: '0-2', markText: '测试', colorStyle: 4, style: 1 });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].endpoint, '/web/book/addBookmark');
    assert.equal(calls[2].opts.body.markText, Buffer.from('测试', 'utf8').toString('base64'));
    assert.equal(calls[2].opts.body.type, 1);

    await assert.rejects(
      () => mutate.updateBookmark({ colorStyle: 5 }),
      (err) => err.code === 'INVALID_BOOKMARK_ID',
    );
    await assert.rejects(
      () => mutate.updateBookmark({ bookmarkId: 'bm-1' }),
      (err) => err.code === 'INVALID_UPDATE',
    );
    await mutate.updateBookmark({ bookmarkId: 'bm-1', colorStyle: 5, style: 2 });
    assert.equal(calls.length, 4);
    assert.equal(calls[3].endpoint, '/web/book/updateBookmark');
    assert.deepEqual(calls[3].opts.body, { bookmarkId: 'bm-1', colorStyle: 5, style: 2 });

    await mutate.addToShelf({ bookIds: ['b1'] });
    assert.equal(calls.length, 5);
    assert.equal(calls[4].endpoint, '/mp/shelf/addToShelf');

    await assert.rejects(
      () => mutate.deleteReview({ reviewId: '' }),
      (err) => err.code === 'INVALID_REVIEW_ID',
    );
    await mutate.deleteReview({ reviewId: 'rev-1' });
    assert.equal(calls.length, 6);
    assert.equal(calls[5].endpoint, '/web/review/delete');
    assert.deepEqual(calls[5].opts.body, { reviewId: 'rev-1' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
