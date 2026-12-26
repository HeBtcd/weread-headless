import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCoIndex } from '../src/core/coindex.mjs';
import { writeJsonAtomic } from '../src/core/config.mjs';
import { createRuntime } from '../src/core/runtime.mjs';
import { createMcpHandler } from '../src/mcp/server.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('MCP handler supports initialize, ping, 5 tools, resources, and error codes', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'weread-mcp-test-'));
  try {
    const runtime = createRuntime({ homeDir: home });
    const coIndex = parseCoIndex('<p><span data-wr-co="0">HelloWorld</span></p>');
    writeJsonAtomic(runtime.reader.getChapterCachePath('b1', 'c1'), {
      bookId: 'b1',
      encodeId: 'enc1',
      chapterUid: 'c1',
      chapterTitle: 'Intro',
      capturedAt: new Date().toISOString(),
      rawHtml: '<p><span data-wr-co="0">HelloWorld</span></p>',
      coIndex,
      text: coIndex.text,
    });

    const handler = createMcpHandler({ runtime });

    const init = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.equal(init.result.serverInfo.name, 'weread-headless');

    const ping = await handler.handleRequest({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(ping.result, {});

    const toolsList = await handler.handleRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.deepEqual(
      toolsList.result.tools.map((t) => t.name),
      ['session', 'gateway', 'reader', 'mutate', 'raw'],
    );

    const catalogCall = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'gateway', arguments: { action: 'catalog' } },
    });
    assert.equal(catalogCall.result.structuredContent.ok, true);
    assert.ok(catalogCall.result.structuredContent.count > 5);

    const sessionCall = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'session', arguments: { action: 'status' } },
    });
    assert.equal(sessionCall.result.structuredContent.ok, true);
    assert.equal(sessionCall.result.structuredContent.homeDir, path.resolve(home));

    const resourcesList = await handler.handleRequest({ jsonrpc: '2.0', id: 6, method: 'resources/list' });
    assert.deepEqual(
      resourcesList.result.resources.map((r) => r.uri),
      ['weread://catalog/gateway', 'weread://catalog/web', 'weread://catalog/client'],
    );

    const templatesList = await handler.handleRequest({ jsonrpc: '2.0', id: 7, method: 'resources/templates/list' });
    assert.equal(templatesList.result.resourceTemplates[0].uriTemplate, 'weread://chapter/{bookId}/{chapterUid}');

    const readCatalog = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/read',
      params: { uri: 'weread://catalog/gateway' },
    });
    assert.equal(readCatalog.result.contents[0].mimeType, 'application/json');

    const readWebCatalog = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 81,
      method: 'resources/read',
      params: { uri: 'weread://catalog/web' },
    });
    assert.equal(readWebCatalog.result.contents[0].mimeType, 'application/json');
    assert.ok(JSON.parse(readWebCatalog.result.contents[0].text).some((e) => e.path === '/web/book/bookmarklist'));

    const readClientCatalog = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 82,
      method: 'resources/read',
      params: { uri: 'weread://catalog/client' },
    });
    assert.equal(readClientCatalog.result.contents[0].mimeType, 'application/json');
    assert.ok(JSON.parse(readClientCatalog.result.contents[0].text).some((e) => e.path === '/shelf/deleteArchive'));

    const rawWebCatalog = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 83,
      method: 'tools/call',
      params: { name: 'raw', arguments: { action: 'web_catalog' } },
    });
    assert.equal(rawWebCatalog.result.structuredContent.ok, true);
    assert.ok(rawWebCatalog.result.structuredContent.count > 10);

    const rawClientCatalog = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 84,
      method: 'tools/call',
      params: { name: 'raw', arguments: { action: 'client_catalog' } },
    });
    assert.equal(rawClientCatalog.result.structuredContent.ok, true);
    assert.equal(rawClientCatalog.result.structuredContent.count, 3);

    await handler.handleRequest({
      jsonrpc: '2.0',
      id: 85,
      method: 'tools/call',
      params: { name: 'session', arguments: { action: 'configure', clientVid: '999', clientSkey: 'sk' } },
    });
    const sessionAfter = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 86,
      method: 'tools/call',
      params: { name: 'session', arguments: { action: 'status' } },
    });
    assert.equal(sessionAfter.result.structuredContent.client.hasCredentials, true);
    assert.equal(sessionAfter.result.structuredContent.client.vid, '999');

    const readChapter = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 9,
      method: 'resources/read',
      params: { uri: 'weread://chapter/b1/c1?offset=0&limit=5' },
    });
    assert.equal(readChapter.result.contents[0].text, 'Hello');

    const unknownTool = await handler.handleRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'nope', arguments: {} },
    });
    assert.equal(unknownTool.error.code, -32602);

    const invalidRpc = await handler.handleRequest({ jsonrpc: '1.0', id: 11, method: 'ping' });
    assert.equal(invalidRpc.error.code, -32600);

    await runtime.dispose();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI smoke checks --help and gateway catalog', () => {
  const cliPath = path.join(REPO_ROOT, 'bin', 'weread-headless.mjs');
  const helpOut = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
  const helpJson = JSON.parse(helpOut);
  assert.equal(helpJson.name, 'weread-headless');
  assert.deepEqual(helpJson.primitives, ['session', 'gateway', 'reader', 'mutate', 'raw', 'mcp']);

  const catalogOut = execFileSync(process.execPath, [cliPath, 'gateway', 'catalog'], { encoding: 'utf8' });
  const catalogJson = JSON.parse(catalogOut);
  assert.equal(catalogJson.ok, true);
  assert.ok(catalogJson.endpoints.some((e) => e.api_name === '/shelf/sync'));
});
