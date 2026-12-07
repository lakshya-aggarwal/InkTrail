import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { createMemoryRepository } from '../../src/memory/memory-repository.js';
import { importLegacyLibrary } from '../../src/migration/legacy-sqlite-import-service.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { createSourceRepository } from '../../src/sources/source-repository.js';

const BOOK = 'https://www.kujiang.com/book/9';
const url = (id) => `${BOOK}/${id}`;
const catalog = { entries: [1, 2, 3].map((n) => ({ ordinal: n, sourceUrl: url(n), sourceTitle: `第${n}章` })) };

function legacyFolder(chapters, extra = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'legacy-sqlite-'));
  const legacy = new DatabaseSync(join(folder, 'webnovels.sqlite'));
  legacy.exec(`
    create table translations (cache_key text primary key, provider text, source_url text, source_hash text, model text, prompt_version text, glossary_terms text, entry text, translated_at text, updated_at text);
    create table chapters (source_url text primary key, cache_key text, row text, updated_at text);
    create table learned_names (source text, translation text, type text, gender text, chapters text, status text, first_seen text, last_seen text, suggested text);
  `);
  for (const chapter of chapters) {
    for (const version of chapter.versions) {
      legacy.prepare('insert into translations values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        version.key, 'ollama', chapter.url, 'h', version.model, 'v3', null,
        JSON.stringify({ title: version.title ?? 'Chapter', paragraphs: version.paragraphs }), version.at, version.at
      );
    }
    legacy.prepare('insert into chapters values (?, ?, ?, ?)').run(chapter.url, chapter.served, '{}', '2026-12-01');
  }
  legacy.prepare("insert into learned_names values ('叶无缺', 'Ye Wuque', 'name', 'male', '[1]', 'pending', 'a', 'b', '')").run();
  legacy.close();
  return { folder, ...extra };
}

function inktrail() {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-12-05T00:00:00.000Z');
  const repositories = {
    novels: createNovelRepository(database, clock),
    chapters: createChapterRepository(database, clock),
    sources: createSourceRepository(database, clock),
    memory: createMemoryRepository(database, clock)
  };
  return { database, repositories, clock };
}

const para = (source, translation) => ({ source, translation });
const memory = { terms: [{ source: '叶无缺', translation: 'Ye Wuque', type: 'name', gender: 'male' }], corrections: [{ from: 'Foo', to: 'Bar' }] };

function run(env, folder, options = {}) {
  return importLegacyLibrary({
    ...env, legacyDatabasePath: join(folder, 'webnovels.sqlite'), memory, readingProgress: { url: url(2), readAt: '2026-12-02T00:00:00.000Z' },
    catalog, bookUrl: BOOK, novelTitle: 'God of War', ...options
  });
}

test('imports chapters, makes the served version the newest revision, and copies memory, names and progress', () => {
  const env = inktrail();
  const { folder } = legacyFolder([
    { url: url(1), served: 'old', versions: [
      { key: 'old', model: 'qwen2.5:72b', at: '2026-11-01', paragraphs: [para('甲', 'A'), para('乙', 'B')] },
      { key: 'newer', model: 'qwen3.6', at: '2026-12-01', paragraphs: [para('甲', 'A2'), para('乙', 'B2')] }
    ] },
    { url: url(2), served: 'only', versions: [{ key: 'only', model: 'qwen2.5:72b', at: '2026-11-02', paragraphs: [para('丙', 'C')] }] }
  ]);

  const report = run(env, folder);

  assert.equal(report.chapters.new, 2);
  assert.equal(report.revisionsAdded, 3);
  const revisions = env.database.prepare("select revision, meta_json from translation_revisions tr join chapters c on c.id = tr.chapter_id where c.chapter_number = 1 order by revision").all();
  assert.deepEqual(revisions.map((row) => JSON.parse(row.meta_json).cacheKey), ['newer', 'old']);
  assert.equal(env.database.prepare('select count(*) as n from corrections').get().n, 1);
  assert.equal(env.database.prepare('select count(*) as n from memory_entries').get().n, 1);
  assert.equal(env.database.prepare('select count(*) as n from learned_names').get().n, 1);
  assert.equal(env.database.prepare('select chapter_number from reading_progress').get().chapter_number, 2);
  assert.equal(env.database.prepare('select count(*) as count from chapter_read_state').get().count, 1);
});

test('running the import again adds nothing', () => {
  const env = inktrail();
  const { folder } = legacyFolder([{ url: url(1), served: 'a', versions: [{ key: 'a', model: 'm', at: '2026-11-01', paragraphs: [para('甲', 'A')] }] }]);
  run(env, folder);
  const again = run(env, folder);

  assert.equal(again.revisionsAdded, 0);
  assert.equal(again.chapters.new, 0);
  assert.equal(env.database.prepare('select count(*) as n from translation_revisions').get().n, 1);
});

test('keeps exact paragraphs that would not survive blank-line joining', () => {
  const env = inktrail();
  const { folder } = legacyFolder([{ url: url(1), served: 'a', versions: [
    { key: 'a', model: 'm', at: '2026-11-01', paragraphs: [para('甲', 'A\n'), para('乙', 'B')] }
  ] }]);
  run(env, folder);

  const meta = JSON.parse(env.database.prepare('select meta_json from translation_revisions').get().meta_json);
  assert.deepEqual(meta.translationParagraphs, ['A\n', 'B']);
});

test('a chapter missing from the catalog blocks the import and writes nothing', () => {
  const env = inktrail();
  const { folder } = legacyFolder([{ url: url(99), served: 'a', versions: [{ key: 'a', model: 'm', at: '2026-11-01', paragraphs: [para('甲', 'A')] }] }]);
  const report = run(env, folder);

  assert.match(report.aborted, /not_in_catalog/);
  assert.equal(env.database.prepare('select count(*) as n from novels').get().n, 0);
});

test('a dry run reports the plan and writes nothing', () => {
  const env = inktrail();
  const { folder } = legacyFolder([{ url: url(1), served: 'a', versions: [{ key: 'a', model: 'm', at: '2026-11-01', paragraphs: [para('甲', 'A')] }] }]);
  const report = run(env, folder, { dryRun: true });

  assert.equal(report.dryRun, true);
  assert.equal(report.importable, 1);
  assert.equal(env.database.prepare('select count(*) as n from novels').get().n, 0);
});

test('InkTrail source text that differs from the legacy text is kept and the legacy split is stored', () => {
  const env = inktrail();
  const novel = env.repositories.novels.createNovel({ title: 'God of War', sourceUrl: BOOK });
  const source = env.repositories.sources.createOrGetNovelSource({ novelId: novel.id, site: 'kujiang', externalNovelId: '9', sourceUrl: BOOK, normalizedUrl: BOOK, title: 'God of War' });
  const chapter = env.repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber: 1, title: '第1章', originalText: '甲\n\n新增\n\n乙', sourceUrl: url(1) });
  env.repositories.sources.createChapterSource({
    novelId: novel.id, chapterId: chapter.id, novelSourceId: source.id, site: 'kujiang', externalChapterId: '1', sourceUrl: url(1), normalizedUrl: url(1),
    sourceTitle: '第1章', previousSourceUrl: null, nextSourceUrl: null, fetchedAt: '2026-10-01T00:00:00.000Z', contentSha256: 'x'
  });
  const { folder } = legacyFolder([{ url: url(1), served: 'a', versions: [{ key: 'a', model: 'm', at: '2026-11-01', paragraphs: [para('甲', 'A'), para('乙', 'B')] }] }]);
  const report = run(env, folder);

  assert.equal(report.chapters.sourceDiffers, 1);
  assert.equal(env.database.prepare('select original_text from chapters').get().original_text, '甲\n\n新增\n\n乙');
  assert.deepEqual(JSON.parse(env.database.prepare('select meta_json from translation_revisions').get().meta_json).sourceParagraphs, ['甲', '乙']);
});
