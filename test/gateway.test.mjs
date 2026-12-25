import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createConfigStore, resolvePaths } from '../src/core/config.mjs';
import { createGatewayClient, extractEncodeIdFromBookInfo } from '../src/core/gateway.mjs';

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'weread-gw-test-'));
}

test('gateway sends flat body with Bearer token and returns lossless raw JSON', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    configStore.update({ apiKey: 'wrk-test-key', skillVersion: '1.0.4' });

    const seen = [];
    const gateway = createGatewayClient({
      paths,
      configStore,
      fetchImpl: async (url, init) => {
        seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ books: [{ bookId: '123', extraNested: { keep: true } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const res = await gateway.call('/shelf/sync', { bookId: '123', customFlag: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.skillVersion, '1.0.4');
    assert.deepEqual(res.raw.books[0].extraNested, { keep: true });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].headers.Authorization, 'Bearer wrk-test-key');
    assert.deepEqual(seen[0].body, {
      bookId: '123',
      customFlag: 1,
      api_name: '/shelf/sync',
      skill_version: '1.0.4',
    });
    assert.equal('params' in seen[0].body, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('gateway auto-upgrades skill_version on errcode 99 and persists it', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    configStore.update({ apiKey: 'wrk-test-key', skillVersion: '1.0.2' });

    const versions = [];
    const gateway = createGatewayClient({
      paths,
      configStore,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        versions.push(body.skill_version);
        if (versions.length === 1) {
          return new Response(
            JSON.stringify({ errcode: 99, errmsg: 'upgrade required', upgrade_info: { latest_version: '1.0.9' } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: 1, total: 42 }), { status: 200 });
      },
    });

    const res = await gateway.call('/book/info', { bookId: '999' });
    assert.equal(res.ok, true);
    assert.equal(res.upgradedFrom, '1.0.2');
    assert.equal(res.skillVersion, '1.0.9');
    assert.deepEqual(versions, ['1.0.2', '1.0.9']);
    assert.equal(configStore.getStored().skillVersion, '1.0.9');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('gateway throws MISSING_API_KEY when no key configured', async () => {
  const home = makeTempHome();
  const prev = process.env.WEREAD_API_KEY;
  delete process.env.WEREAD_API_KEY;
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    const gateway = createGatewayClient({ paths, configStore });
    await assert.rejects(() => gateway.call('/shelf/sync'), (err) => err.code === 'MISSING_API_KEY');
  } finally {
    if (prev !== undefined) process.env.WEREAD_API_KEY = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('extractEncodeIdFromBookInfo parses deepLink v parameter', () => {
  assert.equal(
    extractEncodeIdFromBookInfo({ deepLink: 'https://weread.qq.com/web/reader/abc123?v=encXYZ456&ref=agent' }),
    'encXYZ456',
  );
  assert.equal(extractEncodeIdFromBookInfo({ data: { encodeId: 'directEnc' } }), 'directEnc');
  assert.equal(extractEncodeIdFromBookInfo({}), null);
});
