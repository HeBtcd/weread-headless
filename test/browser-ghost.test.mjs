import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { attachGhostModeRoute, createBrowserSession, shouldBlockGhostRequest } from '../src/core/browser.mjs';
import { createConfigStore, readJsonIfExists, resolvePaths } from '../src/core/config.mjs';
import { createReader, encodeBookId, selectBestCapture } from '../src/core/reader.mjs';

test('shouldBlockGhostRequest blocks only POST /web/book/read', () => {
  assert.equal(shouldBlockGhostRequest('https://weread.qq.com/web/book/read', 'POST'), true);
  assert.equal(shouldBlockGhostRequest('https://weread.qq.com/web/book/read?x=1', 'post'), true);
  assert.equal(shouldBlockGhostRequest('https://weread.qq.com/web/book/read?bookId=123', 'GET'), false);
  assert.equal(shouldBlockGhostRequest('https://weread.qq.com/web/review/add', 'POST'), false);
});

test('attachGhostModeRoute fulfills POST and continues GET /web/book/read', async () => {
  let registeredPattern = '';
  let handler = null;
  const fakeTarget = {
    async route(pattern, fn) {
      registeredPattern = pattern;
      handler = fn;
    },
  };

  await attachGhostModeRoute(fakeTarget);
  assert.equal(registeredPattern, '**/web/book/read*');

  const fulfilled = [];
  let continued = 0;

  await handler({
    request: () => ({ url: () => 'https://weread.qq.com/web/book/read', method: () => 'POST' }),
    fulfill: async (resp) => fulfilled.push(resp),
    continue: async () => {
      continued += 1;
    },
  });
  await handler({
    request: () => ({ url: () => 'https://weread.qq.com/web/book/read?bookId=42', method: () => 'GET' }),
    fulfill: async (resp) => fulfilled.push(resp),
    continue: async () => {
      continued += 1;
    },
  });

  assert.equal(fulfilled.length, 1);
  assert.equal(fulfilled[0].status, 200);
  assert.equal(fulfilled[0].body, '{"errCode":0}');
  assert.equal(continued, 1);
});

test('BrowserSession enqueue serializes concurrent operations with max concurrency 1', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'weread-browser-test-'));
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    const session = createBrowserSession({ paths, configStore });

    let active = 0;
    let maxActive = 0;
    const order = [];

    const makeTask = (id, delayMs) =>
      session.enqueue(async () => {
        active += 1;
        if (active > maxActive) maxActive = active;
        order.push(`start:${id}`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        order.push(`end:${id}`);
        active -= 1;
        return id;
      });

    const results = await Promise.all([makeTask(1, 30), makeTask(2, 10), makeTask(3, 5)]);
    assert.deepEqual(results, [1, 2, 3]);
    assert.equal(maxActive, 1);
    assert.deepEqual(order, ['start:1', 'end:1', 'start:2', 'end:2', 'start:3', 'end:3']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('selectBestCapture filters stale URL captures and picks highest co-span count', () => {
  const oldUrl = 'https://weread.qq.com/web/reader/0633241059b4260632af2bf';
  const newUrl = 'https://weread.qq.com/web/reader/0633241059b4260632af2bfkf7132c6022cf7177163c01c';
  const makeHtml = (spanCount, padLen = 0) =>
    Array.from({ length: spanCount }, (_, i) => `<span data-wr-co="${i}">a</span>`).join('') + 'x'.repeat(padLen);

  const staleCap = { url: oldUrl, ts: 1, html: makeHtml(137, 8000) };
  const stubCap = { url: newUrl, ts: 2, html: makeHtml(2, 1200) };
  const realCap = { url: newUrl, ts: 3, html: makeHtml(500, 1000) };

  const pickedFull = selectBestCapture([staleCap, stubCap, realCap], {
    navigated: true,
    urlBeforeClick: oldUrl,
    currentUrl: newUrl,
  });
  assert.equal(pickedFull.capture, realCap);
  assert.equal(pickedFull.coSpanCount, 500);

  const pickedStub = selectBestCapture([staleCap, stubCap], {
    navigated: true,
    urlBeforeClick: oldUrl,
    currentUrl: newUrl,
  });
  assert.equal(pickedStub.capture, stubCap);
  assert.notEqual(pickedStub.capture, staleCap);

  const pickedNone = selectBestCapture([staleCap], {
    navigated: true,
    urlBeforeClick: oldUrl,
    currentUrl: newUrl,
  });
  assert.equal(pickedNone, null);

  const pickedNoNav = selectBestCapture([stubCap, staleCap, realCap], {
    navigated: false,
    urlBeforeClick: oldUrl,
    currentUrl: oldUrl,
  });
  assert.equal(pickedNoNav.capture, realCap);
});

test('encodeBookId matches verified WeRead ID formats and caches without gateway', async () => {
  assert.equal(encodeBookId('635942'), '0633241059b4260632af2bf');
  assert.equal(encodeBookId('3300069130'), '1cc32fc0813ab8181g010e2c');
  assert.equal(
    encodeBookId('CB_GTfGg3GhO9rh78P79f5A23YW'),
    'd4542cb3643425f47546647673347684f3972683738503739663541323359571c3',
  );

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'weread-enc-test-'));
  try {
    const paths = resolvePaths(home);
    const reader = createReader({ paths });
    const resolved = await reader.resolveEncodeId({ bookId: '635942' });
    assert.equal(resolved, '0633241059b4260632af2bf');
    assert.deepEqual(readJsonIfExists(paths.bookMapFile, {}), { 635942: '0633241059b4260632af2bf' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
