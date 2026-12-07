import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { makeEpub } from '../fixtures/make-epub.js';

test('EPUB import previews overlaps, never overwrites, and reads without translation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-epub-'));
  const app = await createApp({ databasePath: join(directory, 'inktrail.sqlite') });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const send = async (path, buffer, type = 'application/epub+zip') => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': type }, body: buffer });
    return { status: response.status, body: await response.json() };
  };
  const get = async (path) => (await fetch(`${base}${path}`)).json();

  const first = makeEpub({ title: 'Fixture Book (5 to 6)', chapters: [['Chapter 5: Start', 'It&#8217;s the <em>start</em>.'], ['Chapter 6: Next', 'More story.']] });
  assert.equal((await send('/epub-imports', first, 'text/plain')).status, 415);
  assert.equal((await send('/epub-imports', Buffer.from('not a zip'))).status, 400);
  assert.equal((await send('/epub-imports', makeEpub({ language: 'zh', chapters: [['Chapter 1', 'x']] }))).status, 400);

  const preview = (await send('/epub-imports/preview', first)).body;
  assert.deepEqual([preview.title, preview.newCount, preview.firstChapterNumber, preview.skippedPages.items], ['Fixture Book', 2, 5, ['Table of Contents']]);
  assert.deepEqual((await get('/novels')).items, []);

  assert.equal((await send('/epub-imports?title=%20', first)).status, 400);
  const created = await send('/epub-imports?title=Fixture%20Book', first);
  assert.equal(created.status, 201);
  const { novelId } = created.body;
  assert.equal((await send('/epub-imports', first)).body.alreadyImported, true);

  const second = makeEpub({ title: 'Fixture Book', chapters: [['Chapter 6: Next', 'More story.'], ['Chapter 6: Rewritten', 'Other words.'], ['Bonus Chapter 7: End', 'The end.']] });
  const overlap = (await send('/epub-imports/preview', second)).body;
  assert.deepEqual([overlap.targetNovelId, overlap.newCount, overlap.identicalCount, overlap.conflicts.count], [novelId, 1, 1, 1]);
  assert.equal((await send(`/epub-imports?novelId=${novelId}`, second)).body.importedCount, 1);

  const novel = (await get('/novels')).items[0];
  assert.equal(novel.firstChapterNumber, 5);
  const chapter = await get(`/novels/${novelId}/chapters/5`);
  assert.deepEqual([chapter.paragraphs, chapter.needsTranslation, chapter.sourceLanguage], [['It’s the start.'], false, 'en']);
  assert.deepEqual((await get(`/novels/${novelId}/chapters/6`)).paragraphs, ['More story.']);

  const details = await get(`/novels/${novelId}/metadata`);
  assert.deepEqual([details.fields.author.value, details.fields.summary_en.value, details.tags, details.hasCover], ['An Author', 'A story.', ['Martial Arts'], true]);

  const json = (body) => send('/jobs', JSON.stringify(body), 'application/json');
  assert.equal((await json({ novelId, type: 'translate_chapters', target: { from: 5, to: 5 } })).status, 409);
  assert.equal((await send(`/novels/${novelId}/chapters/5/translations`, '{}', 'application/json')).status, 409);
});
