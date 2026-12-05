import assert from 'node:assert/strict';
import test from 'node:test';
import { englishQuantities, normalizeChineseNumbers, onlyQuantitiesChanged, parseChineseNumber, repairNumbers } from '../../src/translation/numbers.js';

test('Chinese 万/亿 numbers become digits, except approximations and idioms', () => {
  assert.equal(parseChineseNumber('十二万八千'), 128000);
  assert.equal(normalizeChineseNumbers('他有五万灵石，两亿人，数十亿，十万火急。'), '他有50,000灵石，200,000,000人，数十亿，十万火急。');
});

test('English quantities are read from digits, scales and number words', () => {
  assert.deepEqual([...englishQuantities('He paid 108,000 stones.')], [108000]);
  assert.deepEqual([...englishQuantities('A debt of 1.5 million')].includes(1500000), true);
  assert.deepEqual([...englishQuantities('one hundred and eight thousand')], [108000]);
});

test('a number fix is accepted only when nothing but quantities changed', () => {
  assert.equal(onlyQuantitiesChanged('He paid ten thousand and eight thousand stones.', 'He paid 108,000 stones.', [108000]), true);
  assert.equal(onlyQuantitiesChanged('He paid ten thousand and eight thousand stones.', 'He quietly paid 108,000 stones.', [108000]), false);
  assert.equal(onlyQuantitiesChanged('He paid ten thousand and eight thousand stones.', 'He paid 18,000 stones.', [108000]), false);
});

test('misread quantities are repaired, bad fixes are ignored and a failing model changes nothing', async () => {
  const sourceSegments = ['他付了十万八千灵石。', '他付了五万灵石。'];
  const paragraphs = ['He paid ten thousand and eight thousand stones.', 'He paid 50,000 stones.'];
  const fixed = await repairNumbers({ sourceSegments, paragraphs, fixNumbers: async (items) => new Map(items.map((item) => [item.id, 'He paid 108,000 stones.'])) });
  assert.deepEqual(fixed.paragraphs, ['He paid 108,000 stones.', 'He paid 50,000 stones.']);

  const ignored = await repairNumbers({ sourceSegments, paragraphs, fixNumbers: async (items) => new Map(items.map((item) => [item.id, 'He gave away everything.'])) });
  assert.deepEqual(ignored.paragraphs, paragraphs);

  const failed = await repairNumbers({ sourceSegments, paragraphs, fixNumbers: async () => { throw new Error('offline'); } });
  assert.equal(failed.repaired, false);
});
