#!/usr/bin/env node
// Sets a novel's translation profile from a JSON file. Back up the data first (scripts/backup-local-data.js).
// Usage: node scripts/apply-translation-profile.js --db <sqlite> --novel-id <id> --profile <json> [--dry-run]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const { values } = parseArgs({ options: { db: { type: 'string' }, 'novel-id': { type: 'string' }, profile: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
if (!values.db || !values['novel-id'] || !values.profile) {
  console.error('Usage: apply-translation-profile.js --db <sqlite> --novel-id <id> --profile <json> [--dry-run]');
  process.exit(2);
}
const profile = JSON.parse(readFileSync(values.profile, 'utf8'));
if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('profile must be a JSON object');
const database = new DatabaseSync(values.db);
const novel = database.prepare('select title from novels where id = ?').get(values['novel-id']);
if (!novel) throw new Error(`no novel ${values['novel-id']}`);
if (values['dry-run']) {
  console.log(`Would set the translation profile of "${novel.title}" (${Object.keys(profile).join(', ')})`);
} else {
  database.prepare('update novels set translation_profile_json = ?, updated_at = ? where id = ?').run(JSON.stringify(profile), new Date().toISOString(), values['novel-id']);
  console.log(`Set the translation profile of "${novel.title}" (${Object.keys(profile).join(', ')})`);
}
database.close();
