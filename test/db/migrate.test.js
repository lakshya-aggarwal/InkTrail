import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';

const originalMigration14 = `create trigger novel_sources_reject_foreign_kujiang_source_identity
before insert on novel_sources
when new.site = 'kujiang' and exists (
  select 1
  from source_identities
  where site = 'kujiang'
    and canonical_book_url = new.normalized_url
    and novel_id <> new.novel_id
)
begin
  select raise(abort, 'Kujiang source identity belongs to another novel');
end;

create trigger source_identities_reject_foreign_kujiang_novel_source
before insert on source_identities
when new.site = 'kujiang' and exists (
  select 1
  from novel_sources
  where site = 'kujiang'
    and normalized_url = new.canonical_book_url
    and novel_id <> new.novel_id
)
begin
  select raise(abort, 'Kujiang source already belongs to another novel');
end;
`;

const migrationNamesThrough16 = [
  '001-library.sql', '002-sources.sql', '003-normalize-kujiang-novel-source-urls.sql',
  '004-translation-consistency.sql', '005-enforce-translation-consistency-ownership.sql',
  '006-guard-translation-consistency-parent-ownership.sql', '007-durable-jobs-and-epub.sql',
  '008-guard-job-targets-and-claims.sql', '009-guard-job-checkpoint-chapter-ownership.sql',
  '010-kujiang-source-catalogs.sql', '011-durable-source-import-jobs.sql',
  '012-novelping-source-resolutions.sql', '013-vetted-source-identities.sql',
  '014-guard-kujiang-source-identity-ownership.sql',
  '015-guard-kujiang-source-identity-ownership-updates.sql',
  '016-validate-historical-kujiang-source-identity-ownership.sql'
];

function installMigrationsThrough16(database, now) {
  for (const [index, name] of migrationNamesThrough16.entries()) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(index + 1, now);
  }
}

test('migration 14 remains byte-for-byte equal to its published insert guards', () => {
  assert.equal(
    readFileSync(new URL('../../src/db/migrations/014-guard-kujiang-source-identity-ownership.sql', import.meta.url), 'utf8'),
    originalMigration14
  );
});

test('migration creates library and source provenance tables', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  // FTS5 creates shadow tables named novel_search_*; only the virtual table itself is part of the contract.
  const names = database.prepare("select name from sqlite_master where type = 'table' and name not like 'novel_search\\_%' escape '\\' and name not in ('chapter_search_config', 'chapter_search_data', 'chapter_search_docsize', 'chapter_search_idx')").all().map(({ name }) => name);

  assert.deepEqual(names.sort(), [
    'bookmarks',
    'chapter_read_state',
    'chapter_search',
    'chapter_search_map',
    'chapter_search_queue',
    'chapter_search_stale_novels',
    'chapter_sources',
    'chapters',
    'corrections',
    'epub_export_chapters',
    'epub_exports',
    'epub_imports',
    'feedback_reports',
    'job_attempts',
    'job_events',
    'jobs',
    'learned_names',
    'library_entries',
    'memory_entries',
    'name_learning_queue',
    'novel_covers',
    'novel_metadata',
    'novel_search',
    'novel_source_resolutions',
    'novel_sources',
    'novel_tags',
    'novel_web_chapter_links',
    'novel_web_links',
    'novels',
    'reading_progress',
    'schema_migrations',
    'source_catalog_entries',
    'source_catalogs',
    'source_identities',
    'source_resolution_attempts',
    'source_resolution_candidates',
    'tag_aliases',
    'tags',
    'translation_quality_findings',
    'translation_revisions',
    'unmapped_tags'
  ]);
});

test('a chapter number is unique only within its novel', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', '2026-10-11T00:00:00.000Z', '2026-10-11T00:00:00.000Z');
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', '2026-10-11T00:00:00.000Z', '2026-10-11T00:00:00.000Z');
  const insertChapter = database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)');
  insertChapter.run('chapter-a', 'novel-a', 1, 'One', '2026-10-11T00:00:00.000Z');
  insertChapter.run('chapter-b', 'novel-b', 1, 'One', '2026-10-11T00:00:00.000Z');

  assert.equal(database.prepare('select count(*) as count from chapters where chapter_number = 1').get().count, 2);
});

test('migrations are recorded once and source foreign keys are enforced', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations').get().count, 28);
  assert.throws(() => database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'missing-novel', 1, 'One', '2026-10-11T00:00:00.000Z'));
  assert.throws(() => database.prepare(`
    insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values ('source-a', 'missing-novel', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', '2026-10-12T00:00:00.000Z', '2026-10-12T00:00:00.000Z')
  `).run());
  assert.throws(() => database.prepare(`
    insert into chapter_sources (id, novel_id, chapter_id, novel_source_id, site, external_chapter_id, source_url, normalized_url, source_title, fetched_at, content_sha256, created_at)
    values ('chapter-source-a', 'missing-novel', 'missing-chapter', 'missing-source', 'kujiang', '906595', 'https://www.kujiang.com/book/9/906595', 'https://www.kujiang.com/book/9/906595', 'One', '2026-10-12T00:00:00.000Z', 'hash-a', '2026-10-12T00:00:00.000Z')
  `).run());
});

test('source identity storage rejects malformed JSON and a fifth identity at the database boundary', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const now = '2026-10-20T00:00:00.000Z';
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  const insert = database.prepare(`
    insert into source_identities (
      id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
      author, author_aliases_json, chapter_title_aliases_json, created_at
    ) values (?, 'novel-a', 'kujiang', ?, '源小说', ?, null, '[]', '{}', ?)
  `);

  assert.throws(() => insert.run('bad-json', 'https://www.kujiang.com/book/9', '{', now));
  for (const bookId of [9, 10, 11, 12]) {
    insert.run(`identity-${bookId}`, `https://www.kujiang.com/book/${bookId}`, '[]', now);
  }
  assert.throws(() => insert.run('identity-13', 'https://www.kujiang.com/book/13', '[]', now), /source identity limit reached/);
});

test('source identity storage rejects a fifth identity moved into another novel at the database boundary', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  const now = '2026-10-21T00:00:00.000Z';
  migrate(database);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  const insert = database.prepare(`
    insert into source_identities (
      id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
      author, author_aliases_json, chapter_title_aliases_json, created_at
    ) values (?, ?, 'kujiang', ?, '源小说', '[]', null, '[]', '{}', ?)
  `);
  for (const bookId of [9, 10, 11, 12]) {
    insert.run(`identity-a-${bookId}`, 'novel-a', `https://www.kujiang.com/book/${bookId}`, now);
  }
  insert.run('identity-b-13', 'novel-b', 'https://www.kujiang.com/book/13', now);

  assert.throws(() => database.prepare("update source_identities set novel_id = 'novel-a' where id = 'identity-b-13'").run(), /source identity limit reached/);
  database.prepare("update source_identities set novel_id = 'novel-a' where id = 'identity-a-9'").run();

  assert.equal(database.prepare("select count(*) as count from source_identities where novel_id = 'novel-a'").get().count, 4);
  assert.equal(database.prepare("select novel_id from source_identities where id = 'identity-b-13'").get().novel_id, 'novel-b');
});

test('version 16 databases with five source identities require repair before migration 17', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-21T00:00:00.000Z';
  installMigrationsThrough16(database, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  const insert = database.prepare(`
    insert into source_identities (
      id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
      author, author_aliases_json, chapter_title_aliases_json, created_at
    ) values (?, ?, 'kujiang', ?, '源小说', '[]', null, '[]', '{}', ?)
  `);
  for (const bookId of [9, 10, 11, 12]) {
    insert.run(`identity-a-${bookId}`, 'novel-a', `https://www.kujiang.com/book/${bookId}`, now);
  }
  insert.run('identity-b-13', 'novel-b', 'https://www.kujiang.com/book/13', now);
  database.prepare("update source_identities set novel_id = 'novel-a' where id = 'identity-b-13'").run();

  assert.throws(() => migrate(database), /repair required: source identity limit exceeded/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 17').get().count, 0);
});

test('valid version 16 databases upgrade through migration 17', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  installMigrationsThrough16(database, '2026-10-21T00:00:00.000Z');

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 17').get().count, 1);
});

test('source identity ownership triggers reject direct cross-novel Kujiang writes', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  const now = '2026-10-20T00:00:00.000Z';
  migrate(database);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare(`
    insert into source_identities (
      id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
      author, author_aliases_json, chapter_title_aliases_json, created_at
    ) values ('identity-a', 'novel-a', 'kujiang', 'https://www.kujiang.com/book/9', 'A', '[]', null, '[]', '{}', ?)
  `).run(now);
  const insertSource = database.prepare(`
    insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values (?, ?, 'kujiang', ?, ?, ?, ?, ?)
  `);

  assert.throws(() => insertSource.run('source-b', 'novel-b', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', now, now), /source identity belongs to another novel/);
  insertSource.run('source-identity-a', 'novel-a', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', now, now);
  insertSource.run('source-a', 'novel-a', '10', 'https://www.kujiang.com/book/10', 'https://www.kujiang.com/book/10', now, now);
  assert.throws(() => database.prepare(`
    insert into source_identities (
      id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
      author, author_aliases_json, chapter_title_aliases_json, created_at
    ) values ('identity-b', 'novel-b', 'kujiang', 'https://www.kujiang.com/book/10', 'B', '[]', null, '[]', '{}', ?)
  `).run(now), /source already belongs to another novel/);

  const identityOwnerUpdate = database.prepare("update source_identities set novel_id = 'novel-b' where id = 'identity-a'");
  const sourceOwnerUpdate = database.prepare("update novel_sources set novel_id = 'novel-b' where id = 'source-identity-a'");

  assert.throws(() => identityOwnerUpdate.run(), /source already belongs to another novel/);
  assert.throws(() => sourceOwnerUpdate.run(), /source identity belongs to another novel/);
  assert.equal(database.prepare("select novel_id from source_identities where id = 'identity-a'").get().novel_id, 'novel-a');
  assert.equal(database.prepare("select novel_id from novel_sources where id = 'source-identity-a'").get().novel_id, 'novel-a');
});

test('version 13 databases with conflicting Kujiang source identity ownership require repair before migration 16', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-20T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql'],
    [12, '012-novelping-source-resolutions.sql'], [13, '013-vetted-source-identities.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare(`insert into source_identities (
    id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
    author, author_aliases_json, chapter_title_aliases_json, created_at
  ) values ('identity-a', 'novel-a', 'kujiang', 'https://www.kujiang.com/book/9', 'A', '[]', null, '[]', '{}', ?)`)
    .run(now);
  database.prepare(`insert into novel_sources (
    id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at
  ) values ('source-b', 'novel-b', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`)
    .run(now, now);

  assert.throws(() => migrate(database), /repair required: conflicting Kujiang source identity ownership/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 16').get().count, 0);
});

test('version 13 databases with matching Kujiang source ownership upgrade through migration 16', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-20T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql'],
    [12, '012-novelping-source-resolutions.sql'], [13, '013-vetted-source-identities.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare(`insert into source_identities (
    id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
    author, author_aliases_json, chapter_title_aliases_json, created_at
  ) values ('identity-a', 'novel-a', 'kujiang', 'https://www.kujiang.com/book/9', 'A', '[]', null, '[]', '{}', ?)`)
    .run(now);
  database.prepare(`insert into novel_sources (
    id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at
  ) values ('source-a', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`)
    .run(now, now);

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 14').get().count, 1);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 15').get().count, 1);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 16').get().count, 1);
});

test('version 14 databases gain Kujiang source ownership update guards through migration 15', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-20T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql'],
    [12, '012-novelping-source-resolutions.sql'], [13, '013-vetted-source-identities.sql'],
    [14, '014-guard-kujiang-source-identity-ownership.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare(`insert into source_identities (
    id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
    author, author_aliases_json, chapter_title_aliases_json, created_at
  ) values ('identity-a', 'novel-a', 'kujiang', 'https://www.kujiang.com/book/9', 'A', '[]', null, '[]', '{}', ?)`)
    .run(now);
  database.prepare(`insert into novel_sources (
    id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at
  ) values ('source-a', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`)
    .run(now, now);

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 14').get().count, 1);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 15').get().count, 1);
  assert.throws(() => database.prepare("update source_identities set novel_id = 'novel-b' where id = 'identity-a'").run(), /source already belongs to another novel/);
  assert.throws(() => database.prepare("update novel_sources set novel_id = 'novel-b' where id = 'source-a'").run(), /source identity belongs to another novel/);
  assert.equal(database.prepare("select novel_id from source_identities where id = 'identity-a'").get().novel_id, 'novel-a');
  assert.equal(database.prepare("select novel_id from novel_sources where id = 'source-a'").get().novel_id, 'novel-a');
});

test('original version 14 conflicts require repair before migration 16', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-20T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql'],
    [12, '012-novelping-source-resolutions.sql'], [13, '013-vetted-source-identities.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare(`insert into source_identities (
    id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
    author, author_aliases_json, chapter_title_aliases_json, created_at
  ) values ('identity-a', 'novel-a', 'kujiang', 'https://www.kujiang.com/book/9', 'A', '[]', null, '[]', '{}', ?)`)
    .run(now);
  database.prepare(`insert into novel_sources (
    id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at
  ) values ('source-b', 'novel-b', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`)
    .run(now, now);
  database.exec(originalMigration14);
  database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(14, now);

  assert.throws(() => migrate(database), /repair required: conflicting Kujiang source identity ownership/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 16').get().count, 0);
});

test('valid original version 14 databases upgrade through migration 16', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-20T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql'],
    [12, '012-novelping-source-resolutions.sql'], [13, '013-vetted-source-identities.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.exec(originalMigration14);
  database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(14, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare(`insert into source_identities (
    id, novel_id, site, canonical_book_url, novel_title, novel_title_aliases_json,
    author, author_aliases_json, chapter_title_aliases_json, created_at
  ) values ('identity-a', 'novel-a', 'kujiang', 'https://www.kujiang.com/book/9', 'A', '[]', null, '[]', '{}', ?)`)
    .run(now);
  database.prepare(`insert into novel_sources (
    id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at
  ) values ('source-a', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`)
    .run(now, now);

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 15').get().count, 1);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 16').get().count, 1);
});

test('additive migration preserves existing translation revisions', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  database.exec(readFileSync(new URL('../../src/db/migrations/001-library.sql', import.meta.url), 'utf8'));
  database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(1, '2026-10-11T00:00:00.000Z');
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', '2026-10-11T00:00:00.000Z', '2026-10-11T00:00:00.000Z');
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', '2026-10-11T00:00:00.000Z');
  database.prepare('insert into translation_revisions (id, chapter_id, revision, translated_text, provider, model, created_at) values (?, ?, ?, ?, ?, ?, ?)').run('revision-a', 'chapter-a', 1, 'First', 'test', 'test', '2026-10-11T00:00:00.000Z');

  migrate(database);

  assert.equal(database.prepare('select translated_text from translation_revisions where id = ?').get('revision-a').translated_text, 'First');
  assert.equal(database.prepare("select count(*) as count from sqlite_master where type = 'table' and name in ('translation_quality_findings', 'memory_entries', 'feedback_reports')").get().count, 3);
});

test('ownership triggers reject direct cross-novel translation records', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  migrate(database);
  const now = '2026-10-13T00:00:00.000Z';
  const insertNovel = database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)');
  const insertChapter = database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)');
  const insertRevision = database.prepare('insert into translation_revisions (id, chapter_id, revision, translated_text, provider, model, created_at) values (?, ?, ?, ?, ?, ?, ?)');
  insertNovel.run('novel-a', 'A', now, now);
  insertNovel.run('novel-b', 'B', now, now);
  insertChapter.run('chapter-a', 'novel-a', 1, 'One', now);
  insertChapter.run('chapter-b', 'novel-b', 2, 'Two', now);
  insertRevision.run('revision-a', 'chapter-a', 1, 'A', 'test', 'test', now);
  insertRevision.run('revision-b', 'chapter-b', 1, 'B', 'test', 'test', now);

  assert.throws(() => database.prepare(`
    insert into translation_quality_findings (id, novel_id, translation_revision_id, kind, details, created_at)
    values ('finding-a', 'novel-a', 'revision-b', 'gap', 'gap', ?)
  `).run(now));
  assert.throws(() => database.prepare(`
    insert into feedback_reports (
      id, novel_id, chapter_id, translation_revision_id, selected_text, source_context, translated_context,
      proposed_correction, reason, status, created_at, updated_at
    ) values ('feedback-a', 'novel-a', 'chapter-a', 'revision-b', 'text', 'source', 'translation', 'correction', 'reason', 'pending', ?, ?)
  `).run(now, now));
  database.prepare(`
    insert into translation_quality_findings (id, novel_id, translation_revision_id, kind, details, created_at)
    values ('finding-b', 'novel-a', 'revision-a', 'gap', 'gap', ?)
  `).run(now);
  assert.throws(() => database.prepare("update translation_revisions set chapter_id = 'chapter-b' where id = 'revision-a'").run(), /translation revision chapter cannot change/);
  database.prepare(`
    insert into feedback_reports (
      id, novel_id, chapter_id, translation_revision_id, selected_text, source_context, translated_context,
      proposed_correction, reason, status, created_at, updated_at
    ) values ('feedback-b', 'novel-a', 'chapter-a', 'revision-a', 'text', 'source', 'translation', 'correction', 'reason', 'pending', ?, ?)
  `).run(now, now);
  assert.throws(() => database.prepare("update chapters set novel_id = 'novel-b' where id = 'chapter-a'").run(), /chapter novel cannot change/);
  assert.equal(database.prepare("select novel_id from chapters where id = 'chapter-a'").get().novel_id, 'novel-a');
  assert.equal(database.prepare("select chapter_id from translation_revisions where id = 'revision-a'").get().chapter_id, 'chapter-a');
});

test('version 4 databases with invalid ownership require repair before migration 5', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-13T00:00:00.000Z';
  for (const [version, name] of [[1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'], [4, '004-translation-consistency.sql']]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-b', 'novel-b', 1, 'One', now);
  database.prepare('insert into translation_revisions (id, chapter_id, revision, translated_text, provider, model, created_at) values (?, ?, ?, ?, ?, ?, ?)').run('revision-b', 'chapter-b', 1, 'B', 'test', 'test', now);
  database.prepare(`
    insert into translation_quality_findings (id, novel_id, translation_revision_id, kind, details, created_at)
    values ('finding-a', 'novel-a', 'revision-b', 'gap', 'gap', ?)
  `).run(now);
  database.prepare(`
    insert into feedback_reports (
      id, novel_id, chapter_id, translation_revision_id, selected_text, source_context, translated_context,
      proposed_correction, reason, status, created_at, updated_at
    ) values ('feedback-a', 'novel-a', 'chapter-a', 'revision-b', 'text', 'source', 'translation', 'correction', 'reason', 'pending', ?, ?)
  `).run(now, now);

  assert.throws(() => migrate(database), /repair required: cross-novel translation consistency records/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 5').get().count, 0);
});

test('version 8 databases with invalid job checkpoints require repair before migration 9', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-15T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'],
    [2, '002-sources.sql'],
    [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'],
    [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'],
    [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  const insertNovel = database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)');
  insertNovel.run('novel-a', 'A', now, now);
  insertNovel.run('novel-b', 'B', now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', now);
  database.prepare(`
    insert into jobs (id, novel_id, type, target_json, target_hash, idempotency_key, state, priority, current_chapter_id, created_at, updated_at)
    values ('job-a', 'novel-a', 'translate_chapters', '{"chapterNumbers":[1]}', 'hash-a', 'key-a', 'queued', 0, 'chapter-a', ?, ?)
  `).run(now, now);
  database.prepare("update chapters set novel_id = 'novel-b' where id = 'chapter-a'").run();

  assert.throws(() => migrate(database), /repair required: cross-novel job checkpoints/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 9').get().count, 0);
});

test('version 8 databases with valid job checkpoints upgrade through migration 10', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-15T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'],
    [2, '002-sources.sql'],
    [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'],
    [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'],
    [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', now);
  database.prepare(`
    insert into jobs (id, novel_id, type, target_json, target_hash, idempotency_key, state, priority, current_chapter_id, created_at, updated_at)
    values ('job-a', 'novel-a', 'translate_chapters', '{"chapterNumbers":[1]}', 'hash-a', 'key-a', 'queued', 0, 'chapter-a', ?, ?)
  `).run(now, now);

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 10').get().count, 1);
  assert.equal(database.prepare("select novel_id from chapters where id = 'chapter-a'").get().novel_id, 'novel-a');
});

test('version 9 databases retain valid durable job attempts through migration 10', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-17T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'],
    [2, '002-sources.sql'],
    [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'],
    [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'],
    [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'],
    [9, '009-guard-job-checkpoint-chapter-ownership.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', now);
  database.prepare(`
    insert into jobs (id, novel_id, type, target_json, target_hash, state, priority, claimed_at, claim_token, current_chapter_id, created_at, updated_at)
    values ('job-a', 'novel-a', 'translate_chapters', '{"chapterNumbers":[1]}', 'hash-a', 'running', 0, ?, 'claim-a', 'chapter-a', ?, ?)
  `).run(now, now, now);
  database.prepare(`
    insert into job_attempts (id, job_id, novel_id, chapter_id, attempt_number, state, started_at, claim_token)
    values ('attempt-a', 'job-a', 'novel-a', 'chapter-a', 1, 'started', ?, 'claim-a')
  `).run(now);

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from jobs where id = ?').get('job-a').count, 1);
  assert.equal(database.prepare('select count(*) as count from job_attempts where id = ?').get('attempt-a').count, 1);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 10').get().count, 1);
});

test('version 10 databases with malformed durable attempts require repair before migration 11', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-17T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare(`insert into jobs (id, novel_id, type, target_json, target_hash, state, priority, claimed_at, claim_token, created_at, updated_at)
    values ('job-a', 'novel-a', 'translate_chapters', '{"chapterNumbers":[1]}', 'hash-a', 'running', 0, ?, 'claim-a', ?, ?)`)
    .run(now, now, now);
  database.exec('drop trigger job_attempts_ownership_on_insert; drop trigger job_attempts_target_on_insert;');
  database.prepare(`insert into job_attempts (id, job_id, novel_id, chapter_id, attempt_number, state, started_at, claim_token)
    values ('attempt-a', 'job-a', 'novel-a', null, 1, 'started', ?, 'claim-a')`).run(now);

  assert.throws(() => migrate(database), /repair required: invalid durable job records/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 11').get().count, 0);
});

test('version 10 databases with an EPUB chapter checkpoint require repair before migration 11', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-17T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', now);
  database.prepare(`insert into epub_exports (id, novel_id, state, selection_json, snapshot_at, file_name, created_at, updated_at)
    values ('export-a', 'novel-a', 'queued', '{"chapterNumbers":[1]}', ?, 'export-a.epub', ?, ?)`).run(now, now, now);
  database.prepare(`insert into jobs (id, novel_id, type, target_json, target_hash, state, priority, current_chapter_id, created_at, updated_at)
    values ('job-a', 'novel-a', 'build_epub', '{"exportId":"export-a"}', 'hash-a', 'queued', 0, 'chapter-a', ?, ?)`).run(now, now);

  assert.throws(() => migrate(database), /repair required: invalid durable job records/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 11').get().count, 0);
});

test('version 10 databases preserve existing EPUB job references through migration 11', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-17T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare(`insert into epub_exports (id, novel_id, job_id, state, selection_json, snapshot_at, file_name, created_at, updated_at)
    values ('export-a', 'novel-a', null, 'queued', '{"chapterNumbers":[1]}', ?, 'export-a.epub', ?, ?)`).run(now, now, now);
  database.prepare(`insert into jobs (id, novel_id, type, target_json, target_hash, state, priority, created_at, updated_at)
    values ('job-a', 'novel-a', 'build_epub', '{"exportId":"export-a"}', 'hash-a', 'queued', 0, ?, ?)`).run(now, now);
  database.prepare("update epub_exports set job_id = 'job-a' where id = 'export-a'").run();

  migrate(database);

  assert.equal(database.prepare("select job_id from epub_exports where id = 'export-a'").get().job_id, 'job-a');
  assert.equal(database.prepare("select type from jobs where id = 'job-a'").get().type, 'build_epub');
});

test('version 11 databases with invalid source catalog ownership require repair before migration 12', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-18T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare(`insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values ('source-a', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`).run(now, now);
  database.prepare(`insert into source_catalogs (id, novel_id, novel_source_id, site, canonical_book_url, content_sha256, entry_count, created_at)
    values ('catalog-a', 'novel-a', 'source-a', 'kujiang', 'https://www.kujiang.com/book/9', ?, 1, ?)`).run('a'.repeat(64), now);
  database.exec('drop trigger source_catalogs_immutable_on_update');
  database.prepare("update source_catalogs set novel_id = 'novel-b' where id = 'catalog-a'").run();

  assert.throws(() => migrate(database), /repair required: invalid source resolution ownership/);
  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 12').get().count, 0);
});

test('version 11 databases retain valid source catalogs through migration 12', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  t.after(() => database.close());
  const now = '2026-10-18T00:00:00.000Z';
  for (const [version, name] of [
    [1, '001-library.sql'], [2, '002-sources.sql'], [3, '003-normalize-kujiang-novel-source-urls.sql'],
    [4, '004-translation-consistency.sql'], [5, '005-enforce-translation-consistency-ownership.sql'],
    [6, '006-guard-translation-consistency-parent-ownership.sql'], [7, '007-durable-jobs-and-epub.sql'],
    [8, '008-guard-job-targets-and-claims.sql'], [9, '009-guard-job-checkpoint-chapter-ownership.sql'],
    [10, '010-kujiang-source-catalogs.sql'], [11, '011-durable-source-import-jobs.sql']
  ]) {
    database.exec(readFileSync(new URL(`../../src/db/migrations/${name}`, import.meta.url), 'utf8'));
    database.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, now);
  }
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare(`insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values ('source-a', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)`).run(now, now);
  database.prepare(`insert into source_catalogs (id, novel_id, novel_source_id, site, canonical_book_url, content_sha256, entry_count, created_at)
    values ('catalog-a', 'novel-a', 'source-a', 'kujiang', 'https://www.kujiang.com/book/9', ?, 1, ?)`).run('a'.repeat(64), now);

  migrate(database);

  assert.equal(database.prepare('select count(*) as count from schema_migrations where version = 12').get().count, 1);
  assert.equal(database.prepare("select novel_source_id from source_catalogs where id = 'catalog-a'").get().novel_source_id, 'source-a');
});

test('source site identities are unique', () => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const now = '2026-10-12T00:00:00.000Z';
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-a', 'A', now, now);
  database.prepare('insert into novels (id, title, created_at, updated_at) values (?, ?, ?, ?)').run('novel-b', 'B', now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-a', 'novel-a', 1, 'One', now);
  database.prepare(`
    insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values ('source-a', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9', 'https://www.kujiang.com/book/9', ?, ?)
  `).run(now, now);
  assert.throws(() => database.prepare(`
    insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values ('source-b', 'novel-a', 'kujiang', '9', 'https://www.kujiang.com/book/9/other', 'https://www.kujiang.com/book/9/other', ?, ?)
  `).run(now, now));
  database.prepare(`
    insert into chapter_sources (id, novel_id, chapter_id, novel_source_id, site, external_chapter_id, source_url, normalized_url, source_title, fetched_at, content_sha256, created_at)
    values ('chapter-source-a', 'novel-a', 'chapter-a', 'source-a', 'kujiang', '906595', 'https://www.kujiang.com/book/9/906595', 'https://www.kujiang.com/book/9/906595', 'One', ?, 'hash-a', ?)
  `).run(now, now);
  database.prepare('insert into chapters (id, novel_id, chapter_number, title, created_at) values (?, ?, ?, ?, ?)').run('chapter-b', 'novel-b', 1, 'One', now);
  database.prepare(`
    insert into novel_sources (id, novel_id, site, external_novel_id, source_url, normalized_url, selected_at, created_at)
    values ('source-b', 'novel-b', 'kujiang', '10', 'https://www.kujiang.com/book/10', 'https://www.kujiang.com/book/10', ?, ?)
  `).run(now, now);
  assert.throws(() => database.prepare(`
    insert into chapter_sources (id, novel_id, chapter_id, novel_source_id, site, external_chapter_id, source_url, normalized_url, source_title, fetched_at, content_sha256, created_at)
    values ('chapter-source-b', 'novel-b', 'chapter-b', 'source-b', 'kujiang', '906595', 'https://www.kujiang.com/book/10/906595', 'https://www.kujiang.com/book/10/906595', 'One', ?, 'hash-a', ?)
  `).run(now, now));
});

test('migration acquires an immediate transaction before schema work', () => {
  const commands = [];
  const database = {
    exec(sql) {
      commands.push(sql);
      if (sql.startsWith('create table schema_migrations')) {
        throw new Error('migration failed');
      }
    },
    prepare() {
      return { get: () => undefined };
    }
  };

  assert.throws(() => migrate(database), /migration failed/);
  assert.equal(commands[0], 'begin immediate');
  assert.equal(commands.at(-1), 'rollback');
});
