import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { attachGhostModeRoute, createBrowserSession, shouldBlockGhostRequest } from '../src/core/browser.mjs';
import { createConfigStore, resolvePaths } from '../src/core/config.mjs';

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
