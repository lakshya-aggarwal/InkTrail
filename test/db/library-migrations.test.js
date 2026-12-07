import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';

const migrationsDirectory = new URL('../../src/db/migrations/', import.meta.url);

// A database as it exists today: migrations 001 to 018 applied, with a novel, chapter and reading progress.
function databaseBeforeLibraryMigrations() {
  const database = openDatabase({ databasePath: ':memory:' });
  database.exec('create table schema_migrations (version integer primary key, applied_at text not null)');
  for (const name of readdirSync(migrationsDirectory).sort()) {
    const version = Number(/^(\d+)-/.exec(name)?.[1]);
    if (!version || version > 18) continue;
    if (version > 1) database.exec(readFileSync(new URL(name, migrationsDirectory), 'utf8'));
    else database.exec(readFileSync(new URL(name, migrationsDirectory), 'utf8').replace(/create table schema_migrations \([^;]*\);/, ''));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, '2026-10-26T00:00:00.000Z');
  }
  database.prepare("insert into novels (id, title, created_at, updated_at) values ('n1', 'Read Novel', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')").run();
  database.prepare("insert into novels (id, title, created_at, updated_at) values ('n2', 'Unread Novel', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z')").run();
  database.prepare("insert into chapters (id, novel_id, chapter_number, title, original_text, source_url, created_at) values ('c1', 'n1', 5, 'Five', 'text', 'https://x/5', '2026-10-01T00:00:00.000Z')").run();
  database.prepare("insert into reading_progress (novel_id, chapter_number, updated_at) values ('n1', 5, '2026-10-20T00:00:00.000Z')").run();
  return database;
}

test('library migrations keep every existing row and give novels sensible defaults', () => {
  const database = databaseBeforeLibraryMigrations();
  const before = {
    novels: database.prepare('select id, title from novels order by id').all(),
    chapters: database.prepare('select id, chapter_number, original_text from chapters').all()
  };

  migrate(database);

  assert.deepEqual(database.prepare('select id, title from novels order by id').all(), before.novels);
  assert.deepEqual(database.prepare('select id, chapter_number, original_text from chapters').all(), before.chapters);
  const novel = database.prepare("select source_language, target_language, kind, translation_profile_json from novels where id = 'n1'").get();
  assert.deepEqual({ ...novel }, { source_language: 'zh', target_language: 'en', kind: 'web', translation_profile_json: '{}' });
});

test('existing novels join the library and existing progress gains its chapter id', () => {
  const database = databaseBeforeLibraryMigrations();
  migrate(database);

  const entries = database.prepare('select novel_id, status, started_at from library_entries order by novel_id').all().map((row) => ({ ...row }));
  assert.deepEqual(entries, [
    { novel_id: 'n1', status: 'reading', started_at: '2026-10-20T00:00:00.000Z' },
    { novel_id: 'n2', status: 'plan_to_read', started_at: null }
  ]);
  const progress = database.prepare("select chapter_number, chapter_id, source_paragraph from reading_progress where novel_id = 'n1'").get();
  assert.deepEqual({ ...progress }, { chapter_number: 5, chapter_id: 'c1', source_paragraph: null });
});

test('bookmarks, tags, metadata and corrections enforce their constraints', () => {
  const database = databaseBeforeLibraryMigrations();
  migrate(database);
  const now = '2026-12-05T00:00:00.000Z';

  database.prepare("insert into bookmarks (id, novel_id, chapter_id, source_paragraph, snippet, created_at, updated_at) values ('b1', 'n1', 'c1', 3, 'a line', ?, ?)").run(now, now);
  assert.throws(() => database.prepare("insert into bookmarks (id, novel_id, chapter_id, source_paragraph, snippet, created_at, updated_at) values ('b2', 'n1', 'c1', -1, 'x', ?, ?)").run(now, now));
  assert.throws(() => database.prepare("insert into bookmarks (id, novel_id, chapter_id, source_paragraph, snippet, created_at, updated_at) values ('b3', 'n1', 'missing', 0, 'x', ?, ?)").run(now, now));

  database.prepare("insert into tags (id, name, kind, created_at) values ('t1', 'Xuanhuan', 'genre', ?)").run(now);
  database.prepare("insert into tag_aliases (alias, tag_id) values ('玄幻', 't1')").run();
  assert.throws(() => database.prepare("insert into tags (id, name, kind, created_at) values ('t2', 'Bad', 'nonsense', ?)").run(now));
  database.prepare("insert into novel_tags (novel_id, tag_id, source, created_at) values ('n1', 't1', 'kujiang', ?)").run(now);
  assert.throws(() => database.prepare("insert into novel_tags (novel_id, tag_id, source, created_at) values ('n1', 't1', 'manual', ?)").run(now));

  database.prepare("insert into novel_metadata (novel_id, field, value, source, fetched_at) values ('n1', 'author', 'A', 'kujiang', ?)").run(now);
  database.prepare("insert into novel_metadata (novel_id, field, value, source, fetched_at, locked) values ('n1', 'author', 'B', 'manual', ?, 1)").run(now);
  assert.throws(() => database.prepare("insert into novel_metadata (novel_id, field, value, source, fetched_at) values ('n1', 'mood', 'x', 'kujiang', ?)").run(now));

  database.prepare("insert into corrections (id, novel_id, from_text, to_text, origin, created_at) values ('r1', 'n1', 'Zhan', 'Zhan', 'legacy', ?)").run(now);
  assert.throws(() => database.prepare("insert into corrections (id, novel_id, from_text, to_text, origin, created_at) values ('r2', 'n1', '', 'x', 'legacy', ?)").run(now));
});

test('learned names are keyed per novel and catalog search matches stemmed words', () => {
  const database = databaseBeforeLibraryMigrations();
  migrate(database);
  const now = '2026-12-05T00:00:00.000Z';
  const insertName = database.prepare("insert into learned_names (novel_id, source, translation, first_seen, last_seen) values (?, '叶无缺', 'Ye Wuque', ?, ?)");

  insertName.run('n1', now, now);
  insertName.run('n2', now, now);
  assert.throws(() => insertName.run('n1', now, now));

  database.prepare("insert into novel_search (novel_id, title, title_original, author, summary, tags) values ('n1', 'God of War', '战神狂飙', 'Yinian Wangyang', 'A hidden dragon returns', 'Xuanhuan')").run();
  assert.equal(database.prepare("select novel_id from novel_search where novel_search match 'dragons'").get().novel_id, 'n1');
  assert.equal(database.prepare("select novel_id from novel_search where novel_search match '战神狂飙'").get().novel_id, 'n1');
});

test('library migrations apply once and re-running migrate changes nothing', () => {
  const database = databaseBeforeLibraryMigrations();
  migrate(database);
  const counts = () => database.prepare('select (select count(*) from schema_migrations) as migrations, (select count(*) from library_entries) as entries').get();
  const first = { ...counts() };
  migrate(database);
  assert.deepEqual({ ...counts() }, first);
  assert.equal(first.migrations, 23);
});

test('023 resyncs the progress anchor, backfills read chapters and covers new novels', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  migrate(database);
  // Rewind to the state 022 left: no trigger, an anchor that the old reader never moved.
  database.exec(`
    drop trigger library_entry_for_new_novel;
    delete from schema_migrations where version = 23;
    insert into novels (id, title, created_at, updated_at) values ('n', 'N', '2026-01-01', '2026-01-01');
    insert into chapters (id, novel_id, chapter_number, title, original_text, created_at) values
      ('c1', 'n', 1, 'a', 'x', '2026-01-01'), ('c2', 'n', 2, 'b', 'x', '2026-01-01'), ('c3', 'n', 3, 'c', 'x', '2026-01-01');
    insert into reading_progress (novel_id, chapter_number, chapter_id, updated_at) values ('n', 3, 'c1', '2026-02-01');
  `);
  migrate(database);

  assert.equal(database.prepare('select chapter_id from reading_progress').get().chapter_id, 'c3');
  assert.deepEqual(database.prepare('select chapter_id from chapter_read_state order by 1').all().map((row) => row.chapter_id), ['c1', 'c2']);
  assert.equal(database.prepare('select last_opened_at from library_entries').get().last_opened_at, '2026-02-01');
});
