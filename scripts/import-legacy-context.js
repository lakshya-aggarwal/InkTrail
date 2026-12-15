import { parseArgs } from 'node:util';
import { openDatabase } from '../src/db/database.js';
import { migrate } from '../src/db/migrate.js';
import { importLegacyNovelContext } from '../src/migration/legacy-context-import.js';

const usage = 'Usage: node scripts/import-legacy-context.js --db <inktrail.sqlite> --legacy-db <webnovels.sqlite> --novel-id <novel id>';
const { values } = parseArgs({ options: { db: { type: 'string' }, 'legacy-db': { type: 'string' }, 'novel-id': { type: 'string' } } });

if (!values.db || !values['legacy-db'] || !values['novel-id']) {
  console.error(usage);
  process.exitCode = 2;
} else {
  const database = openDatabase({ databasePath: values.db });
  try {
    migrate(database);
    const report = importLegacyNovelContext({ database, legacyDatabasePath: values['legacy-db'], novelId: values['novel-id'] });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    database.close();
  }
}
