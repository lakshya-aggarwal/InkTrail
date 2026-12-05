import assert from 'node:assert/strict';
import test from 'node:test';
import { createServeCorrector } from '../../src/corrections/serve-corrections.js';

const chapter = (translation, source = '') => ({ title: '', paragraphs: [{ source, translation }] });
const run = (config, translation, source) => createServeCorrector(config).correctChapter(chapter(translation, source)).paragraphs[0].translation;

test('a correction matches whole words only', () => {
  assert.equal(run({ corrections: [{ from: 'he', to: 'she' }] }, 'he said the thing', ''), 'she said the thing');
});

test('a scoped correction applies only when the Chinese paragraph contains its source term', () => {
  const corrections = [{ from: 'Divine Light Sea', to: 'Shen Guanghai', source: '神光海' }];
  assert.equal(run({ corrections }, 'Divine Light Sea smiled', '神光海笑了'), 'Shen Guanghai smiled');
  assert.equal(run({ corrections }, 'Divine Light Sea smiled', '别的'), 'Divine Light Sea smiled');
});

test('unless keeps a rule off paragraphs that also contain the guarded Chinese', () => {
  const corrections = [{ from: 'True God', to: 'Qian God', source: '神', unless: '真神' }];
  assert.equal(run({ corrections }, 'True God', '乾神'), 'Qian God');
  assert.equal(run({ corrections }, 'True God', '乾神与真神'), 'True God');
});

test('rules apply in the order given', () => {
  const corrections = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
  assert.equal(run({ corrections }, 'a', ''), 'c');
});

test('glossary terms replace leftover Chinese and space it from adjoining letters', () => {
  const terms = [{ source: '叶无缺', translation: 'Ye Wuque' }];
  assert.equal(run({ terms }, 'Then叶无缺 left', '叶无缺'), 'Then Ye Wuque left');
});

test('sect ranks are replaced by what the Chinese says unless it says 师兄', () => {
  assert.equal(run({}, 'Senior Brother Ye', '叶老哥'), 'Old Brother Ye');
  assert.equal(run({}, 'Senior Brother Ye', '师兄'), 'Senior Brother Ye');
});

test('em dashes become spaced hyphens and titles are corrected without a source', () => {
  const corrector = createServeCorrector({ corrections: [{ from: 'Foo', to: 'Bar' }] });
  const result = corrector.correctChapter({ title: 'Foo — end', paragraphs: [] });
  assert.equal(result.title, 'Bar  -  end');
});
