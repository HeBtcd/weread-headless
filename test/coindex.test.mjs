import assert from 'node:assert/strict';
import test from 'node:test';
import { locateAll, locateExact, parseCoIndex } from '../src/core/coindex.mjs';

test('parseCoIndex expands multi-char spans and computes half-open ranges', () => {
  const html = [
    '<p><span data-wr-co="10">你好世界</span></p>',
    '<p><span data-wr-co="20">A&amp;B &quot;ok&quot; &#39;x&#39;</span></p>',
  ].join('');

  const parsed = parseCoIndex(html);
  assert.equal(parsed.spanCount, 2);
  assert.equal(parsed.minCo, 10);
  assert.equal(parsed.maxCo, 31);
  assert.equal(parsed.text, '你好世界\nA&B "ok" \'x\'');

  const hit = locateExact(parsed, '好世');
  assert.equal(hit.range, '11-13');
  assert.equal(hit.startCo, 11);
  assert.equal(hit.endCo, 13);
  assert.equal(hit.matchedText, '好世');

  const entityHit = locateExact(parsed, 'A&B "ok"');
  assert.equal(entityHit.range, '20-28');
});

test('parseCoIndex preserves exact coordinates when zero-width characters are present', () => {
  const html = '<p><span data-wr-co="100">测\u200b试\ufeff文本</span></p>';
  const parsed = parseCoIndex(html);

  assert.equal(parsed.zeroWidthCount, 2);
  assert.equal(parsed.visibleText, '测试文本');

  const hit = locateExact(parsed, '测试文本');
  assert.equal(hit.startCo, 100);
  assert.equal(hit.endCo, 106);
  assert.equal(hit.range, '100-106');
  assert.equal(hit.matchedText, '测试文本');
});

test('locateAll returns every occurrence and locateExact refuses ambiguity', () => {
  const html = '<p><span data-wr-co="0">反复出现一次，又一次反复出现。</span></p>';
  const parsed = parseCoIndex(html);

  const all = locateAll(parsed, '反复出现');
  assert.equal(all.count, 2);
  assert.equal(all.matchType, 'exact');
  assert.equal(all.matches[0].range, '0-4');
  assert.equal(all.matches[1].range, '10-14');

  assert.throws(
    () => locateExact(parsed, '反复出现'),
    (err) => err.code === 'ABSTRACT_AMBIGUOUS' && err.details.count === 2 && err.details.matches.length === 2,
  );

  const second = locateExact(parsed, '反复出现', { occurrence: 2 });
  assert.equal(second.range, '10-14');
  assert.equal(second.occurrence, 2);

  assert.throws(
    () => locateExact(parsed, '不存在的句子'),
    (err) => err.code === 'ABSTRACT_NOT_FOUND',
  );
});

test('locateAll falls back to whitespace-normalized matching across breaks', () => {
  const html = '<p><span data-wr-co="5">第一段</span></p><p><span data-wr-co="12"> 第二段</span></p>';
  const parsed = parseCoIndex(html);
  const direct = locateExact(parsed, '第一段 第二段');
  assert.equal(direct.range, '5-16');

  const normalized = locateExact(parsed, '第一段   第二段');
  assert.equal(normalized.matchType, 'normalized');
  assert.equal(normalized.range, '5-16');
});
