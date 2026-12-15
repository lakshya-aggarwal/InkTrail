import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConsistency } from '../../src/translation/consistency-check.js';

const terms = [
  { sourceTerm: '神光海', preferredRendering: 'Shen Guanghai' },
  { sourceTerm: '光海', preferredRendering: 'Light Sea' },
  { sourceTerm: '神通', preferredRendering: 'divine ability' },
  { sourceTerm: '宗', preferredRendering: 'Sect' },
  { sourceTerm: '宗', preferredRendering: 'Clan' }
];

test('a memory term in the source whose rendering is missing is flagged once per paragraph', () => {
  const warnings = checkConsistency({ paragraphs: ['Ye Wuque smiled.', 'Divine abilities rose.'], sourceParagraphs: ['神通神通', '神通'], terms });
  assert.deepEqual(warnings, ['Paragraph 1 may not use divine ability for 神通.']);
});

test('a shorter term inside a longer one is not checked on its own, and any scope rendering counts', () => {
  assert.deepEqual(checkConsistency({ paragraphs: ['Shen Guanghai and the clan.'], sourceParagraphs: ['神光海与宗'], terms }), []);
});

test('Chinese left in a paragraph and an unsupported sect rank are flagged', () => {
  const warnings = checkConsistency({ paragraphs: ['He bowed to 师兄.', 'Senior Brother Ye nodded.', 'Junior sister smiled.'], sourceParagraphs: ['他向师兄行礼。', '叶点头。', '师妹笑了。'] });
  assert.deepEqual(warnings, [
    'Paragraph 1 still contains Chinese characters.',
    'Paragraph 2 names a sect rank (senior/junior brother/sister) but the Chinese has no 师兄/师姐/师弟/师妹.'
  ]);
});

test('warnings stop at 80', () => {
  assert.equal(checkConsistency({ paragraphs: Array(100).fill('残'), sourceParagraphs: [] }).length, 80);
});
