import assert from 'node:assert/strict';
import test from 'node:test';
import { NotFoundError } from '../../src/domain/errors.js';
import { createReadingTranslator } from '../../src/translation/reading-translator.js';

// A novel of sourced Chinese chapters 1..count; translated holds the numbers that have English.
function fixture({ count = 10, translated = [], english = false, runningJobChapter = null, unsourced = [] } = {}) {
  const english_ = new Set(translated);
  const calls = [];
  const following = [];
  let gate = null;
  const repositories = {
    library: { getLanguage: () => ({ needsTranslation: !english }) },
    chapters: {
      getReaderChapter(novelId, number) {
        if (number > count) throw new NotFoundError('chapter not found');
        return { id: `c${number}`, translationRevisionId: english_.has(number) ? `r${number}` : null };
      },
      getSourcedChapter(novelId, number) {
        if (number > count || unsourced.includes(number)) throw new NotFoundError('chapter not found');
        return { id: `c${number}` };
      }
    },
    jobs: { listJobs: () => (runningJobChapter.value ? [{ type: 'translate_chapters', state: 'running', currentChapterId: `c${runningJobChapter.value}` }] : []) }
  };
  runningJobChapter ??= { value: null };
  const translationService = {
    async translateChapter({ chapterNumber }) {
      calls.push(chapterNumber);
      if (gate) await gate.promise;
      if (fixture.fail?.has(chapterNumber)) throw Object.assign(new Error('Ollama is not reachable'), { retryable: true });
      english_.add(chapterNumber);
    }
  };
  const linkService = { async ensureFollowingChapters(novelId, number, size) { following.push([number, size]); return []; } };
  const reading = createReadingTranslator({ repositories, translationService, linkService, wait: () => new Promise((resolve) => setImmediate(resolve)) });
  return {
    reading, calls, following, english: english_, runningJobChapter,
    hold() { let release; gate = { promise: new Promise((resolve) => { release = resolve; }) }; return () => { gate = null; release(); }; }
  };
}

test('translates the open chapter first, then reads two ahead, skipping chapters with English', async () => {
  const { reading, calls, following } = fixture({ translated: [5] });
  reading.read('n', 4);
  await reading.idle();
  assert.deepEqual(calls, [4, 6]);
  assert.deepEqual(following, [[4, 2]]);
  assert.deepEqual(reading.status('n'), { chapterNumber: 4, pending: [], current: null, retrying: null, error: null });
});

test('opening another chapter replaces the window once the chapter in flight finishes', async () => {
  const { reading, calls, hold } = fixture();
  const release = hold();
  reading.read('n', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reading.status('n').current, 1);
  reading.read('n', 7);
  assert.deepEqual(reading.status('n').pending, [7, 8, 9]);
  release();
  await reading.idle();
  assert.deepEqual(calls, [1, 7, 8, 9]);
});

test('reopening the same chapter does not restart its window', async () => {
  const { reading, calls } = fixture();
  reading.read('n', 1);
  reading.read('n', 1);
  await reading.idle();
  reading.read('n', 1);
  await reading.idle();
  assert.deepEqual(calls, [1, 2, 3]);
});

test('waits for a chapter a running job is translating instead of translating it twice', async () => {
  const runningJobChapter = { value: 3 };
  const { reading, calls, english } = fixture({ runningJobChapter });
  reading.read('n', 2);
  while (reading.status('n').current !== 3) await new Promise((resolve) => setImmediate(resolve));
  english.add(3);
  runningJobChapter.value = null;
  await reading.idle();
  assert.deepEqual(calls, [2, 4]);
});

test('a chapter that keeps failing is tried three times, then stops the window and says why; reading it again retries', async () => {
  const { reading, calls } = fixture();
  fixture.fail = new Set([1]);
  reading.read('n', 1);
  await reading.idle();
  assert.deepEqual(reading.status('n').error, { chapterNumber: 1, message: 'Ollama is not reachable', retryable: true });
  assert.deepEqual(calls, [1, 1, 1]);
  fixture.fail = null;
  reading.read('n', 1);
  await reading.idle();
  assert.deepEqual(calls, [1, 1, 1, 1, 2, 3]);
  assert.equal(reading.status('n').error, null);
});

test('an English novel and the end of the book need no translation', async () => {
  const english = fixture({ english: true });
  english.reading.read('n', 1);
  await english.reading.idle();
  assert.deepEqual(english.calls, []);
  const last = fixture({ count: 3 });
  last.reading.read('n', 3);
  await last.reading.idle();
  assert.deepEqual(last.calls, [3]);
});

test('an open chapter without a Chinese source reports it; unsourced read-ahead chapters are skipped', async () => {
  const open = fixture({ unsourced: [1] });
  open.reading.read('n', 1);
  await open.reading.idle();
  assert.deepEqual(open.reading.status('n').error, { chapterNumber: 1, message: 'this chapter has no Chinese source to translate from', retryable: false });
  assert.deepEqual(open.calls, []);
  const ahead = fixture({ unsourced: [2] });
  ahead.reading.read('n', 1);
  await ahead.reading.idle();
  assert.deepEqual(ahead.calls, [1, 3]);
});

test('each novel keeps its own window; the novel opened last is served first', async () => {
  const { reading, calls, hold } = fixture();
  const release = hold();
  reading.read('a', 1);
  await new Promise((resolve) => setImmediate(resolve));
  reading.read('b', 5);
  release();
  await reading.idle();
  // a's chapter in flight finishes, then b (newest) runs, then a resumes.
  assert.deepEqual(calls, [1, 5, 6, 7, 2, 3]);
  assert.deepEqual(reading.status('a').pending, []);
  assert.deepEqual(reading.status('b').chapterNumber, 5);
});

test('a chapter that fails once is tried again and the window carries on', async () => {
  const { reading, calls } = fixture();
  let failures = 1;
  fixture.fail = { has: (number) => number === 1 && failures-- > 0 };
  reading.read('n', 1);
  await reading.idle();
  fixture.fail = null;
  assert.deepEqual(calls, [1, 1, 2, 3]);
  assert.deepEqual(reading.status('n'), { chapterNumber: 1, pending: [], current: null, retrying: null, error: null });
});
