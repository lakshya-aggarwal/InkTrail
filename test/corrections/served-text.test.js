import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { createServedTextService } from '../../src/corrections/served-text.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { createExportRepository } from '../../src/epub/export-repository.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { createSourceRepository } from '../../src/sources/source-repository.js';
import { createLibraryService } from '../../src/services/library-service.js';

function setup({ withRules }) {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-12-05T00:00:00.000Z');
  const novel = createNovelRepository(database, clock).createNovel({ title: 'N' });
  const chapters = createChapterRepository(database, clock);
  const chapter = chapters.recordChapter({ novelId: novel.id, chapterNumber: 1, title: '第一章', originalText: '光海\n\n乙', sourceUrl: 'https://www.kujiang.com/book/9/1' });
  chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'Divine Light Sea smiled\n\nB — end', provider: 'p', model: 'm', translatedTitle: 'Chapter 1: Divine Light Sea', meta: {} });
  if (withRules) {
    database.prepare("insert into corrections (id, novel_id, source_term, from_text, to_text, origin, created_at) values ('r1', ?, '光海', 'Divine Light Sea', 'Shen Guanghai', 'legacy', 'now')").run(novel.id);
  }
  const served = createServedTextService(database);
  return { database, novel, chapter, served, library: createLibraryService({ chapters, progress: null, novels: null, served }, null), clock };
}

test('the reader chapter carries corrected text and the English title', () => {
  const { library, novel } = setup({ withRules: true });
  const chapter = library.getReaderChapter(novel.id, 1);

  assert.equal(chapter.translatedText, 'Shen Guanghai smiled\n\nB  -  end');
  assert.equal(chapter.translatedTitle, 'Chapter 1: Divine Light Sea');
  assert.deepEqual(chapter.sourceParagraphs, ['光海', '乙']);
});

test('a novel with no rules is served exactly as stored', () => {
  const { library, novel } = setup({ withRules: false });
  const chapter = library.getReaderChapter(novel.id, 1);

  assert.equal(chapter.translatedText, 'Divine Light Sea smiled\n\nB — end');
  assert.deepEqual(chapter.sourceParagraphs, ['光海', '乙']);
});

test('rule changes apply to the next read without restarting', () => {
  const { library, novel, database } = setup({ withRules: true });
  assert.match(library.getReaderChapter(novel.id, 1).translatedText, /^Shen Guanghai/);
  database.prepare('delete from corrections').run();

  assert.match(library.getReaderChapter(novel.id, 1).translatedText, /^Divine Light Sea/);
});

test('an EPUB snapshot reads corrected text and the English title', () => {
  const { database, novel, chapter, served, clock } = setup({ withRules: true });
  const sources = createSourceRepository(database, clock);
  const source = sources.createOrGetNovelSource({ novelId: novel.id, site: 'kujiang', externalNovelId: '9', sourceUrl: 'https://www.kujiang.com/book/9', normalizedUrl: 'https://www.kujiang.com/book/9', title: 'N' });
  sources.createChapterSource({
    novelId: novel.id, chapterId: chapter.id, novelSourceId: source.id, site: 'kujiang', externalChapterId: '1', sourceUrl: 'https://www.kujiang.com/book/9/1',
    normalizedUrl: 'https://www.kujiang.com/book/9/1', sourceTitle: '第一章', previousSourceUrl: null, nextSourceUrl: null, fetchedAt: '2026-12-05T00:00:00.000Z', contentSha256: 'x'
  });
  const exports = createExportRepository(database, clock, { served });
  const { export: captured } = exports.captureSnapshot({ novelId: novel.id, selection: { startChapterNumber: 1, endChapterNumber: 1 } });
  const [exported] = exports.getExportSnapshot({ novelId: novel.id, exportId: captured.id }).chapters;

  assert.equal(exported.translatedText, 'Shen Guanghai smiled\n\nB  -  end');
  assert.equal(exported.title, 'Chapter 1: Divine Light Sea');
  const [plain] = createExportRepository(database, clock).getExportSnapshot({ novelId: novel.id, exportId: captured.id }).chapters;
  assert.match(plain.translatedText, /^Divine Light Sea/);
});
