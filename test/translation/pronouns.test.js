import assert from 'node:assert/strict';
import test from 'node:test';
import { pronounCandidates, repairPronouns, replaceItWords } from '../../src/translation/pronouns.js';

test('only paragraphs near 它/祂 are candidates, and a quoted “它” excludes its neighbourhood', () => {
  const source = ['他看着祂。', '祂笑了。', '无关。', '无关。', '无关。', '无关。', '“它”来了。', '它走了。'];
  const english = ['He looked at it.', 'It smiled.', 'Nothing here.', 'Nothing here.', 'Nothing here.', 'It rained, it seems.', 'It came.', 'It left.'];
  assert.deepEqual(pronounCandidates(source, english), [0, 1]);
});

test('swaps keep capitalisation and ignore answers that are not a valid swap for that word', () => {
  assert.equal(replaceItWords('It raised its hand and it left.', 1, new Map([[1, 'she'], [2, 'her'], [3, 'itself']])), 'She raised her hand and it left.');
  assert.equal(replaceItWords('It left.', 1, new Map([[1, 'his']])), 'It left.');
});

test('the model decides word by word and code does the swap; a failing model changes nothing', async () => {
  const sourceSegments = ['祂睁开眼。', '祂说话了。'];
  const paragraphs = ['It opened its eyes.', 'It spoke.'];
  const seen = [];
  const fixed = await repairPronouns({ sourceSegments, paragraphs, femaleNames: ['Ye Qingxue'], decide: async (prompt) => { seen.push(prompt); return new Map([[1, 'he'], [2, 'his'], [3, 'he']]); } });
  assert.deepEqual(fixed.paragraphs, ['He opened his eyes.', 'He spoke.']);
  assert.match(seen[0], /\[1:It\]/);
  assert.match(seen[0], /Female characters: Ye Qingxue/);

  const failed = await repairPronouns({ sourceSegments, paragraphs, decide: async () => { throw new Error('offline'); } });
  assert.equal(failed.repaired, false);
});
