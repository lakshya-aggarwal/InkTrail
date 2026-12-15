import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { createServedTextService } from '../../src/corrections/served-text.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { createChapterSearch } from '../../src/search/chapter-search.js';

// Regression: removing chapters from the contentless index left the connection's last insert rowid above 2^53, so
// node:sqlite threw from the next run() anywhere in the app and the indexing queue rolled back forever.
test('chapters that stop being readable leave the index without breaking later writes', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-12-15T00:00:00.000Z');
  const novels = createNovelRepository(database, clock);
  const chapters = createChapterRepository(database, clock);
  const search = createChapterSearch({ database, served: createServedTextService(database) });
  const novel = novels.createNovel({ title: 'English' });
  database.prepare("update novels set source_language = 'en' where id = ?").run(novel.id);
  for (let number = 1; number <= 200; number += 1) {
    chapters.recordChapter({ novelId: novel.id, chapterNumber: number, title: `Chapter ${number}`, originalText: `A lantern in chapter ${number}.` });
  }
  while (search.indexPending(25) > 0);
  assert.equal(search.search({ query: 'lantern' }).total, 200);

  // A Chinese novel with no English yet has nothing to show, so every chapter leaves the index.
  database.prepare("update novels set source_language = 'zh' where id = ?").run(novel.id);
  database.prepare('insert into chapter_search_queue select id from chapters').run();
  while (search.indexPending(25) > 0);

  assert.equal(search.search({ query: 'lantern' }).total, 0);
  assert.equal(database.prepare('select count(*) as count from chapter_search_queue').get().count, 0);
  assert.doesNotThrow(() => database.prepare('update novels set title = ? where id = ?').run('Still writable', novel.id));
  database.close();
});
