import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { ConflictError, NotFoundError, ValidationError } from '../../src/domain/errors.js';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';

function repositories() {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-10-11T00:00:00.000Z');
  return {
    database,
    novels: createNovelRepository(database, clock),
    chapters: createChapterRepository(database, clock)
  };
}

test('translation revisions append instead of overwriting prior text', (t) => {
  const { database, novels, chapters } = repositories();
  t.after(() => database.close());
  const novel = novels.createNovel({ title: 'Ink Trail' });
  const chapter = chapters.recordChapter({ novelId: novel.id, chapterNumber: 1, title: 'Arrival', originalText: 'Chinese', sourceUrl: null });

  const first = chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'First', provider: 'test', model: 'test' });
  const second = chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'Second', provider: 'test', model: 'test' });

  assert.deepEqual(chapters.getReaderChapter(novel.id, 1).translationRevisionId, second.id);
  assert.notEqual(chapters.getReaderChapter(novel.id, 1).translationRevisionId, first.id);
  assert.equal(chapters.getReaderChapter(novel.id, 1).translatedText, 'Second');
  assert.deepEqual(chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['First', 'Second']);
});

test('reader chapters stay within their novel and use stored chapter order', (t) => {
  const { database, novels, chapters } = repositories();
  t.after(() => database.close());
  const first = novels.createNovel({ title: 'First' });
  const second = novels.createNovel({ title: 'Second' });
  chapters.recordChapter({ novelId: first.id, chapterNumber: 1, title: 'One', originalText: 'One' });
  chapters.recordChapter({ novelId: first.id, chapterNumber: 3, title: 'Three', originalText: 'Three' });
  chapters.recordChapter({ novelId: first.id, chapterNumber: 8, title: 'Eight', originalText: 'Eight' });
  chapters.recordChapter({ novelId: second.id, chapterNumber: 3, title: 'Other', originalText: 'Other' });

  const readerChapter = chapters.getReaderChapter(first.id, 3);
  assert.equal(readerChapter.title, 'Three');
  assert.equal(readerChapter.previousChapterNumber, 1);
  assert.equal(readerChapter.nextChapterNumber, 8);
});

test('validates chapter inputs and prevents duplicate chapter numbers per novel', (t) => {
  const { database, novels, chapters } = repositories();
  t.after(() => database.close());
  const novel = novels.createNovel({ title: 'Ink Trail' });
  const input = { novelId: novel.id, chapterNumber: 1, title: 'One', originalText: 'Original' };

  chapters.recordChapter(input);
  assert.throws(() => chapters.recordChapter(input), ConflictError);
  assert.throws(() => chapters.recordChapter({ ...input, chapterNumber: 0 }), ValidationError);
  assert.throws(() => chapters.addTranslationRevision({ chapterId: 'missing', translatedText: 'Text', provider: 'test', model: 'test' }), NotFoundError);
});

test('chapters are found by the number in their title, by English or Chinese title text, or by position', (t) => {
  const { database, novels, chapters } = repositories();
  t.after(() => database.close());
  const novel = novels.createNovel({ title: 'Jump' });
  const record = (chapterNumber, title) => chapters.recordChapter({ novelId: novel.id, chapterNumber, title, originalText: '文', sourceUrl: null });
  record(1, '第一章：归来');
  const second = record(2, '第二章：灯火');
  record(3, '作者的话');
  record(4, '第三章：100%_剑');
  chapters.addTranslationRevision({ chapterId: second.id, translatedText: 'Lamp', provider: 'test', model: 'test', translatedTitle: 'Chapter 2: Lamp Fire' });
  const find = (query, limit) => chapters.findChapters(novel.id, { query, limit }).map((item) => [item.chapterNumber, item.title]);

  assert.deepEqual(find('2'), [[2, 'Chapter 2: Lamp Fire']]);
  assert.deepEqual(find('3'), [[4, '第三章：100%_剑']]);
  assert.deepEqual(find('4'), [[4, '第三章：100%_剑']], 'no title names chapter 4, so the fourth chapter is the answer');
  assert.deepEqual(find('lamp'), [[2, 'Chapter 2: Lamp Fire']]);
  assert.deepEqual(find('灯火'), [[2, 'Chapter 2: Lamp Fire']]);
  assert.deepEqual(find('%_'), [[4, '第三章：100%_剑']]);
  assert.deepEqual(find('', 2), [[1, '第一章：归来'], [2, 'Chapter 2: Lamp Fire']]);
  assert.throws(() => find('x', 51), ValidationError);
  assert.throws(() => chapters.findChapters('missing', {}), NotFoundError);
});
