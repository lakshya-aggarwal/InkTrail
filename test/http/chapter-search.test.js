import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/app.js';
import { makeEpub } from '../fixtures/make-epub.js';

test('chapter search follows what the reader shows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-search-'));
  const databasePath = join(directory, 'inktrail.sqlite');
  let answer = 'Old Zhao was running to the Azure Peak past a rune.';
  const app = await createApp({ databasePath, translationProvider: { provider: 'fake', model: 'fake', async translate() { return { paragraphs: ['Nothing here.', answer] }; } } });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const post = async (path, body, type = 'application/json') => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': type }, body })).json();
  const search = async (q, extra = {}) => {
    const response = await fetch(`${base}/search?${new URLSearchParams({ q, ...extra })}`);
    return { status: response.status, ...await response.json() };
  };

  const novel = await post('/novels', JSON.stringify({ title: 'Translated' }));
  await post(`/novels/${novel.id}/chapters`, JSON.stringify({ chapterNumber: 1, title: '第一章', originalText: '一\n\n二', sourceUrl: 'https://www.kujiang.com/book/9/1' }));
  assert.equal((await search('azure')).total, 0);
  const database = new DatabaseSync(databasePath);
  t.after(() => database.close());
  const chapterId = database.prepare('select id from chapters').get().id;
  database.prepare("insert into translation_revisions (id, chapter_id, revision, translated_text, provider, model, created_at) values ('r1', ?, 1, ?, 'fake', 'fake', '2026-01-01T00:00:00.000Z')").run(chapterId, `Nothing here.\n\n${answer}`);

  const found = await search('run azure');
  assert.equal(found.total, 1);
  assert.equal(found.items[0].paragraph, 1);
  assert.deepEqual(found.items[0].snippet.filter((part) => part.match).map((part) => part.text), ['running', 'Azure']);
  assert.equal((await search('"azure peak"')).total, 1);
  assert.equal((await search('"peak azure"')).total, 0);
  assert.equal((await search('azure', { novelId: 'other' })).total, 0);
  const plural = await search('"azure peaks" runes');
  assert.deepEqual(plural.items[0].snippet.filter((part) => part.match).map((part) => part.text), ['Azure Peak', 'rune']);
  const mixed = await search('"azure peak" run');
  assert.deepEqual(mixed.items[0].snippet.filter((part) => part.match).map((part) => part.text), ['running', 'Azure Peak']);

  // A correction changes what is served, so the index follows it.
  database.prepare("insert into corrections (id, novel_id, from_text, to_text, origin, created_at) values ('x', ?, 'Azure Peak', 'Jade Summit', 'manual', '2026-01-01T00:00:00.000Z')").run(novel.id);
  assert.equal((await search('"jade summit"')).total, 1);
  assert.equal((await search('azure')).total, 0);

  await post('/epub-imports', makeEpub({ title: 'English', chapters: [['Chapter 3: Lantern', 'A paper lantern.']] }), 'application/epub+zip');
  const english = await search('lantern');
  assert.deepEqual([english.total, english.items[0].chapterNumber, english.items[0].novelTitle, english.pending], [1, 3, 'English', 0]);

  assert.equal((await search('一')).status, 400);
  assert.equal((await search('  "" ')).status, 400);
  assert.equal((await search('a AND (b OR "')).status, 200);
});
