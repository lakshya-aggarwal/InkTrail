import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { NotFoundError, ValidationError } from '../../src/domain/errors.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { readTranslationProfile } from '../../src/translation/chunking.js';
import { createTranslationSettings } from '../../src/translation/translation-settings.js';

test('a novel saves its model and style notes without touching the rest of its profile', (t) => {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  t.after(() => database.close());
  const novel = createNovelRepository(database, () => new Date()).createNovel({ title: 'Settings' });
  database.prepare(`update novels set translation_profile_json = '{"femaleTerms":["林雪"],"repairPronouns":true}' where id = ?`).run(novel.id);
  const settings = createTranslationSettings(database);

  assert.deepEqual(settings.get(novel.id), { model: null, styleNotes: '' });
  assert.deepEqual(settings.update(novel.id, { model: 'qwen2.5:72b', styleNotes: '  Keep 神 as God.  ' }), { model: 'qwen2.5:72b', styleNotes: 'Keep 神 as God.' });
  assert.deepEqual(settings.update(novel.id, { styleNotes: 'Only notes.' }), { model: 'qwen2.5:72b', styleNotes: 'Only notes.' }, 'a field left out is kept');
  assert.deepEqual(settings.update(novel.id, { model: null, styleNotes: '' }), { model: null, styleNotes: '' });
  // Back to the default leaves no empty keys behind, so the prompt version returns to the plain one.
  assert.deepEqual(readTranslationProfile(database, novel.id), { femaleTerms: ['林雪'], repairPronouns: true });

  assert.throws(() => settings.update(novel.id, { model: 'bad model;' }), ValidationError);
  assert.throws(() => settings.update(novel.id, { styleNotes: 'x'.repeat(8001) }), ValidationError);
  assert.throws(() => settings.update(novel.id, { styleNotes: 5 }), ValidationError);
  assert.throws(() => settings.get('missing'), NotFoundError);
});
