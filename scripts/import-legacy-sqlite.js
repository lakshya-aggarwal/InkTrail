import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { createChapterRepository } from '../src/chapters/chapter-repository.js';
import { openDatabase } from '../src/db/database.js';
import { migrate } from '../src/db/migrate.js';
import { importLegacyLibrary } from '../src/migration/legacy-sqlite-import-service.js';
import { createMemoryRepository } from '../src/memory/memory-repository.js';
import { createNovelRepository } from '../src/novels/novel-repository.js';
import { createSourceRepository } from '../src/sources/source-repository.js';
import { createKujiangAdapter } from '../src/sources/kujiang-adapter.js';

const usage = 'Usage: node scripts/import-legacy-sqlite.js --db <inktrail.sqlite> --legacy-dir <folder with webnovels.sqlite> --book-url <kujiang book url> [--catalog <catalog.json>] [--title <novel title>] [--dry-run]';

const { values } = parseArgs({
  options: {
    db: { type: 'string' }, 'legacy-dir': { type: 'string' }, 'book-url': { type: 'string' },
    catalog: { type: 'string' }, title: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }
  }
});

if (!values.db || !values['legacy-dir'] || !values['book-url']) {
  console.error(usage);
  process.exitCode = 2;
} else {
  let database;
  try {
    const dryRun = values['dry-run'];
    const readJson = async (name, fallback) => readFile(join(values['legacy-dir'], name), 'utf8').then(JSON.parse).catch(() => fallback);
    const catalog = values.catalog
      ? JSON.parse(await readFile(values.catalog, 'utf8'))
      : await createKujiangAdapter({ fetch: globalThis.fetch }).fetchCatalog(values['book-url']);
    const [memory, readingProgress] = await Promise.all([readJson('consistency-memory.json', {}), readJson('reading-progress.json', null)]);
    // A dry run must not touch the database at all, so it opens read-only and skips migrations.
    database = dryRun ? new DatabaseSync(values.db, { readOnly: true }) : openDatabase({ databasePath: values.db });
    if (!dryRun) migrate(database);
    const clock = () => new Date();
    const repositories = {
      novels: createNovelRepository(database, clock),
      chapters: createChapterRepository(database, clock),
      sources: createSourceRepository(database, clock),
      memory: createMemoryRepository(database, clock)
    };
    const report = importLegacyLibrary({
      database, repositories, clock, dryRun, memory, readingProgress, catalog,
      legacyDatabasePath: join(values['legacy-dir'], 'webnovels.sqlite'),
      bookUrl: values['book-url'],
      novelTitle: values.title
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.aborted) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    database?.close();
  }
}
