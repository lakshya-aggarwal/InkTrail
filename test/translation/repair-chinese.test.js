import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptableRewrite, applyFragmentTranslations, dropParentheticalChinese, repairChineseFragments } from '../../src/translation/repair-chinese.js';

test('parenthetical English the model already gave replaces the Chinese beside it', () => {
  assert.deepEqual(dropParentheticalChinese(['It involves损耗 (loss/damage) today.']), ['It involves loss today.']);
});

test('fragment terms are substituted in code but not inside English words or beside a repeated word', () => {
  assert.deepEqual(applyFragmentTranslations(['He met 玄天宗 elders.', 'A 默契ly pair.', 'The sect sect 玄天宗 sect.'], [{ term: '玄天宗', translation: 'Xuantian Sect' }, { term: '默契', translation: 'tacit' }]),
    ['He met Xuantian Sect elders.', 'A 默契ly pair.', 'The sect sect 玄天宗 sect.']);
});

test('rewrites that drop or invent content, or keep Chinese, are refused', () => {
  const original = 'He 穿梭ed through the long dark corridor of the old fortress.';
  assert.equal(acceptableRewrite(original, 'He shuttled through the long dark corridor of the old fortress.'), true);
  assert.equal(acceptableRewrite(original, 'He left.'), false);
  assert.equal(acceptableRewrite(original, 'He 穿梭ed through the long dark corridor of the old fortress.'), false);
});

test('terms first, then glued fragments are rewritten, and a failing model keeps the partial repair', async () => {
  const paragraphs = ['They reached 玄天宗 at dawn after a long and quiet march.', 'He 穿梭ed through the long dark corridor of the old fortress.'];
  const result = await repairChineseFragments({
    sourceSegments: ['他们到达玄天宗。', '他穿梭。'],
    paragraphs,
    translateTerms: async () => new Map([['玄天宗', 'Xuantian Sect'], ['穿梭', 'shuttle']]),
    rewriteParagraphs: async (items) => new Map(items.map((item) => [item.id, 'He shuttled through the long dark corridor of the old fortress.']))
  });
  assert.deepEqual(result.paragraphs, ['They reached Xuantian Sect at dawn after a long and quiet march.', 'He shuttled through the long dark corridor of the old fortress.']);
  assert.equal(result.repaired, true);

  const failed = await repairChineseFragments({
    sourceSegments: ['他们到达玄天宗。'],
    paragraphs: ['They reached 玄天宗 at dawn.'],
    translateTerms: async () => { throw new Error('offline'); },
    rewriteParagraphs: async () => new Map()
  });
  assert.deepEqual(failed.paragraphs, ['They reached 玄天宗 at dawn.']);
  assert.equal(failed.repaired, false);
});
