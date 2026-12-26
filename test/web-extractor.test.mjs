import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deobfuscateStringArray,
  extractBalancedFunction,
  extractChunkFiles,
  extractEndpointsFromSource,
} from '../src/core/web-extractor.mjs';
import { KNOWN_WEB_CATALOG, WEB_CATALOG_META } from '../src/core/web-http.mjs';

test('extractBalancedFunction skips braces and brackets inside quoted strings', () => {
  const source = "function _0x1(){var a=['x];}',\"y}\",`z}`];return a;}const after=1;";
  const extracted = extractBalancedFunction(source, 0);
  assert.equal(extracted, "function _0x1(){var a=['x];}',\"y}\",`z}`];return a;}");
});

test('deobfuscateStringArray rotates string table and resolves alias chains', () => {
  const sample = [
    "function _0xabcd(){var _0x99=['junk','/web/review/delete','js/','12345678','3'];_0xabcd=function(){return _0x99;};return _0xabcd();}",
    'function _0x1234(i){var _0x5555=_0xabcd();_0x1234=function(k){return _0x5555[k-0x10];};return _0x1234(i);}',
    '(function(fn,target){var a=fn();while(target-->0){a.push(a.shift());}}(_0xabcd,1));',
    'var _0xa=_0x1234,_0xb=_0xa;',
    'const url=_0xb(0x10);',
    'const p=_0xa(0x11)+"/"+({0x5:_0xb(0x12)}[id])+".js";',
  ].join('');

  const result = deobfuscateStringArray(sample);
  assert.equal(result.decoderName, '_0x1234');
  assert.equal(result.arraySize, 5);
  assert.ok(result.replacedCount >= 3);
  assert.ok(result.decoded.includes('"/web/review/delete"'));
  assert.ok(result.decoded.includes('"js/"'));
  assert.ok(result.decoded.includes('"12345678"'));
});

test('extractChunkFiles parses hex-keyed chunk maps after deobfuscation', () => {
  const decoded = 'var u = "js/" + (id) + "." + {0x0:"4b87c97e",0xe:"ee5878ab",12:"abcdef01"}[id] + ".js";';
  const files = extractChunkFiles(decoded);
  assert.deepEqual(files, ['0.4b87c97e.js', '14.ee5878ab.js', '12.abcdef01.js']);
});

test('extractEndpointsFromSource separates route vs api, infers methods, and skips assets', () => {
  const decoded = [
    "{path:'/web/shelf/archive/:archiveId',component:fn}",
    "http.post('/web/review/delete',{reviewId:1})",
    "http.get('/web/book/bookmarklist',{params:{syncKey:0}})",
    "const img='/web/static/logo.png';",
    "const asset='/web/wrwebnjlogic/js/app.js';",
  ].join(';');

  const map = extractEndpointsFromSource(decoded, 'chunk-0.js');
  assert.equal(map.has('/web/static/logo.png'), false);
  assert.equal(map.has('/web/wrwebnjlogic/js/app.js'), false);
  assert.equal(map.get('/web/shelf/archive/:archiveId').kind, 'route');
  assert.equal(map.get('/web/review/delete').kind, 'api');
  assert.ok(map.get('/web/review/delete').methods.has('POST'));
  assert.ok(map.get('/web/book/bookmarklist').methods.has('GET'));
});

test('generated KNOWN_WEB_CATALOG contains >= 100 entries and verified quirks', () => {
  assert.ok(WEB_CATALOG_META.count >= 100);
  assert.ok(KNOWN_WEB_CATALOG.length >= 100);
  const byPath = new Map(KNOWN_WEB_CATALOG.map((e) => [e.path, e]));
  assert.ok(byPath.get('/web/book/bookmarklist')?.note?.includes('syncKey=0'));
  assert.ok(byPath.has('/web/review/delete'));
  assert.ok(byPath.has('/web/book/addBookmark'));
  assert.ok(byPath.has('/web/cos/receive'));
  assert.ok(byPath.has('/mp/shelf/addToShelf'));
});
