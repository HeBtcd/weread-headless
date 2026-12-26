import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { KNOWN_CLIENT_CATALOG, createClientHttpClient } from '../src/core/client-http.mjs';
import { DEFAULT_CLIENT_UA, DEFAULT_CLIENT_V, createConfigStore, resolvePaths } from '../src/core/config.mjs';
import { IMPORT_TXT_MAX_BYTES, createMutator } from '../src/core/mutate.mjs';

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'weread-client-test-'));
}

test('client-http throws MISSING_CLIENT_CREDENTIALS when vid or skey is missing', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    const clientHttp = createClientHttpClient({
      configStore,
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
    });
    await assert.rejects(
      () => clientHttp.request('GET', '/shelf/sync'),
      (err) => err.code === 'MISSING_CLIENT_CREDENTIALS',
    );
    assert.ok(KNOWN_CLIENT_CATALOG.some((e) => e.path === '/shelf/archive'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('client-http sends vid, skey, v, User-Agent headers and preserves raw JSON', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    configStore.update({ clientVid: '123456789', clientSkey: 'native-skey' });
    const captured = [];
    const clientHttp = createClientHttpClient({
      configStore,
      fetchImpl: async (url, init) => {
        captured.push({ url, init });
        return new Response(JSON.stringify({ succ: 1, archive: [] }), { status: 200 });
      },
    });

    const res = await clientHttp.request('GET', '/shelf/sync', {
      query: { userFlag: 0, synckey: '', teenmode: 0, album: 1 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.sessionExpired, false);
    assert.equal(res.raw.succ, 1);
    assert.equal(captured[0].url, 'https://i.weread.qq.com/shelf/sync?userFlag=0&synckey=&teenmode=0&album=1');
    assert.equal(captured[0].init.headers.vid, '123456789');
    assert.equal(captured[0].init.headers.skey, 'native-skey');
    assert.equal(captured[0].init.headers.v, DEFAULT_CLIENT_V);
    assert.equal(captured[0].init.headers['User-Agent'], DEFAULT_CLIENT_UA);
    assert.equal(captured[0].init.headers.Accept, 'application/json');

    const postRes = await clientHttp.request('POST', '/shelf/archive', {
      body: { bookIds: ['b1'], albumIds: [], archiveId: 0, name: 'Test' },
    });
    assert.equal(postRes.ok, true);
    assert.equal(captured[1].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(captured[1].init.body), {
      bookIds: ['b1'],
      albumIds: [],
      archiveId: 0,
      name: 'Test',
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('client-http flags sessionExpired on -2012 or HTTP 401 without losing raw payload', async () => {
  const home = makeTempHome();
  try {
    const paths = resolvePaths(home);
    const configStore = createConfigStore(paths);
    configStore.update({ clientVid: '1', clientSkey: 'expired' });
    const clientHttp = createClientHttpClient({
      configStore,
      fetchImpl: async () => new Response(JSON.stringify({ errcode: -2012, errmsg: '登录超时' }), { status: 401 }),
    });
    const res = await clientHttp.request('GET', '/shelf/sync');
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
    assert.equal(res.sessionExpired, true);
    assert.deepEqual(res.raw, { errcode: -2012, errmsg: '登录超时' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('mutate.archiveBooks and mutate.deleteArchive enforce safety invariants', async () => {
  const calls = [];
  const clientHttp = {
    async request(method, endpoint, opts) {
      calls.push({ method, endpoint, opts });
      return { ok: true, status: 200, method, url: `https://i.weread.qq.com${endpoint}`, raw: { succ: 1 } };
    },
  };
  const mutate = createMutator({ clientHttp });

  await assert.rejects(
    () => mutate.archiveBooks({ bookIds: ['b1'], archiveId: 0, name: '' }),
    (err) => err.code === 'INVALID_ARCHIVE_NAME',
  );
  await assert.rejects(
    () => mutate.archiveBooks({ bookIds: ['b1'], archiveId: -1, name: 'x' }),
    (err) => err.code === 'INVALID_ARCHIVE_ID',
  );
  await mutate.archiveBooks({ bookIds: ['b1', 'b2'], archiveId: 0, name: 'NewGroup' });
  assert.equal(calls[0].endpoint, '/shelf/archive');
  assert.deepEqual(calls[0].opts.body, {
    bookIds: ['b1', 'b2'],
    albumIds: [],
    archiveId: 0,
    name: 'NewGroup',
  });

  await assert.rejects(
    () => mutate.deleteArchive({ archiveId: 1 }),
    (err) => err.code === 'PROTECTED_ARCHIVE',
  );
  await assert.rejects(
    () => mutate.deleteArchive({ archiveId: 0 }),
    (err) => err.code === 'INVALID_ARCHIVE_ID',
  );
  await mutate.deleteArchive({ archiveId: 42 });
  assert.equal(calls[1].endpoint, '/shelf/deleteArchive');
  assert.deepEqual(calls[1].opts.body, { archiveId: 42, removeBooks: 0 });
});

test('mutate.importBook validates files and returns bookId/encodeId/title on mocked upload', async () => {
  const dir = makeTempHome();
  try {
    const emptyFile = path.join(dir, 'empty.epub');
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    const badExt = path.join(dir, 'note.exe');
    fs.writeFileSync(badExt, 'abc');
    const bigTxt = path.join(dir, 'big.txt');
    const fd = fs.openSync(bigTxt, 'w');
    fs.ftruncateSync(fd, IMPORT_TXT_MAX_BYTES + 1);
    fs.closeSync(fd);
    const validEpub = path.join(dir, 'book.epub');
    fs.writeFileSync(validEpub, 'fake-epub-bytes');

    const listeners = new Map();
    const fakePage = {
      on(event, fn) {
        listeners.set(event, fn);
      },
      off(event) {
        listeners.delete(event);
      },
      async goto() {},
      locator() {
        return {
          async waitFor() {},
          async setInputFiles(p) {
            assert.equal(p, path.resolve(validEpub));
            const handler = listeners.get('response');
            if (handler) {
              await handler({
                url: () => 'https://weread.qq.com/web/cos/receive',
                json: async () => ({
                  bookInfo: {
                    bookId: 'CB_12345',
                    title: 'Demo Book',
                    deepLink: 'weread://reader?v=enc_abc123',
                  },
                }),
              });
            }
          },
        };
      },
      async evaluate() {
        return '导入完成';
      },
    };
    const fakeBrowser = {
      async enqueue(fn) {
        return fn();
      },
      async ensureContextUnlocked() {
        return { page: fakePage };
      },
    };
    const mutate = createMutator({ browserSession: fakeBrowser });

    await assert.rejects(
      () => mutate.importBook({ filePath: path.join(dir, 'missing.epub') }),
      (err) => err.code === 'FILE_NOT_FOUND',
    );
    await assert.rejects(
      () => mutate.importBook({ filePath: emptyFile }),
      (err) => err.code === 'EMPTY_FILE',
    );
    await assert.rejects(
      () => mutate.importBook({ filePath: badExt }),
      (err) => err.code === 'UNSUPPORTED_FILE_TYPE',
    );
    await assert.rejects(
      () => mutate.importBook({ filePath: bigTxt }),
      (err) => err.code === 'FILE_TOO_LARGE',
    );

    const res = await mutate.importBook({ filePath: validEpub, timeoutMs: 5000 });
    assert.equal(res.ok, true);
    assert.equal(res.bookId, 'CB_12345');
    assert.equal(res.encodeId, 'enc_abc123');
    assert.equal(res.title, 'Demo Book');
    assert.equal(listeners.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
