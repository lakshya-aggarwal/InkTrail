import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { importLegacyNovelContext } from '../../src/migration/legacy-context-import.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';

const hero = { name: 'Ye Wuque', cultivationLevel: 'Saint', sectAffiliation: '', relationshipToProtagonist: 'Protagonist' };
const url = (id) => `https://www.kujiang.com/book/9/${id}`;

test('legacy contexts land on their chapters once, with one copy of the furthest memory', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'inktrail-context-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const legacyPath = join(directory, 'webnovels.sqlite');
  const legacy = new DatabaseSync(legacyPath);
  legacy.exec('create table context_snapshots (chapter_key text primary key, snapshot text not null, updated_at text not null)');
  const snapshot = (location, memory) => JSON.stringify({ generator: 'ollama/qwen2.5:72b', generatedAt: '2026-12-02T00:00:00.000Z', context: { characters: [hero], location }, characterMemory: memory });
  for (const [key, value] of [[url(12), snapshot('City', [hero])], [url(10), snapshot('Valley', [])], [url(99), snapshot('Elsewhere', [])]]) {
    legacy.prepare('insert into context_snapshots values (?, ?, ?)').run(key, value, 'now');
  }
  legacy.close();

  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  t.after(() => database.close());
  const clock = () => new Date('2026-12-15T00:00:00.000Z');
  const chapters = createChapterRepository(database, clock);
  const novel = createNovelRepository(database, clock).createNovel({ title: 'War God' });
  const revisions = {};
  for (const [number, id] of [[1, 10], [2, 11], [3, 12]]) {
    const chapter = chapters.recordChapter({ novelId: novel.id, chapterNumber: number, title: `第${number}章`, originalText: '走。', sourceUrl: url(id) });
    revisions[number] = chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'Go.', provider: 'legacy', model: 'm', meta: {} }).id;
  }
  chapters.addTranslationRevision({ chapterId: chapters.getReaderChapter(novel.id, 3).id, translatedText: 'Go on.', provider: 'p', model: 'm', meta: {} });

  const report = importLegacyNovelContext({ database, legacyDatabasePath: legacyPath, novelId: novel.id });
  assert.deepEqual(report, { snapshots: 3, unmatched: 1, imported: 2, alreadyPresent: 0, memoryChapter: 3 });
  const rows = database.prepare(`
    select chapters.chapter_number as number, translation_revision_id as revision, prior_chapter_number as prior, json_extract(context_json, '$.location') as location
    from chapter_contexts join chapters on chapters.id = chapter_id order by number
  `).all().map((row) => ({ ...row }));
  // Chapter 3 keeps its legacy revision, so InkTrail's newer one makes its context stale.
  assert.deepEqual(rows, [{ number: 1, revision: revisions[1], prior: null, location: 'Valley' }, { number: 3, revision: revisions[3], prior: 1, location: 'City' }]);
  assert.deepEqual({ ...database.prepare('select chapter_number, memory_json from novel_context_memory').get() }, { chapter_number: 3, memory_json: JSON.stringify([hero]) });

  assert.deepEqual(importLegacyNovelContext({ database, legacyDatabasePath: legacyPath, novelId: novel.id }), { snapshots: 3, unmatched: 1, imported: 0, alreadyPresent: 2, memoryChapter: 3 });
});
