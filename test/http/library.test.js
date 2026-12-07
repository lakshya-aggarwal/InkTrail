import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/app.js';

test('shelf, progress anchors, bookmarks and catalog search', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-library-'));
  const app = await createApp({ databasePath: join(directory, 'inktrail.sqlite') });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };

  const { body: novel } = await call('POST', '/novels', { title: "战神归来 God of War's Return" });
  for (const chapterNumber of [1, 2, 3]) {
    await call('POST', `/novels/${novel.id}/chapters`, { chapterNumber, title: `Chapter ${chapterNumber}`, originalText: 'one\n\ntwo\n\nthree' });
  }
  const entry = async () => (await call('GET', '/library')).body.items[0];
  assert.equal((await entry()).status, 'plan_to_read');

  const progress = `/novels/${novel.id}/reading-progress`;
  assert.equal((await call('PATCH', progress, { chapterNumber: 2, sourceParagraph: 3 })).status, 400);
  assert.equal((await call('PATCH', progress, { chapterNumber: 2, sourceParagraph: 2 })).body.readingProgress.sourceParagraph, 2);
  assert.deepEqual([(await entry()).status, (await entry()).readChapterCount, (await entry()).currentChapterTitle], ['reading', 0, 'Chapter 2']);
  await call('PATCH', progress, { chapterNumber: 3, completed: true });
  assert.equal((await entry()).readChapterCount, 2, 'stepping forward finishes 2; reaching the end finishes 3');
  await call('PATCH', progress, { chapterNumber: 1 });
  assert.equal((await entry()).readChapterCount, 2, 'going back never lowers the count');

  const bookmarks = `/novels/${novel.id}/bookmarks`;
  assert.equal((await call('POST', bookmarks, { chapterNumber: 1, sourceParagraph: 9 })).status, 400);
  const { body: bookmark } = await call('POST', bookmarks, { chapterNumber: 1, sourceParagraph: 1 });
  assert.deepEqual([bookmark.snippet, bookmark.note, bookmark.chapterNumber], ['two', '', 1]);
  assert.equal((await call('PATCH', `${bookmarks}/${bookmark.id}`, { note: 'x' })).body.note, 'x');
  assert.equal((await call('GET', '/bookmarks')).body.items.length, 1);
  assert.equal((await call('DELETE', `${bookmarks}/${bookmark.id}`)).status, 204);
  assert.equal((await call('DELETE', `${bookmarks}/${bookmark.id}`)).status, 404);

  for (const [query, count] of [["god war's", 1], ['归来', 1], ['"-: OR (', 0], ['!!!', 0], ['absent', 0]]) {
    const result = await call('GET', `/library?q=${encodeURIComponent(query)}`);
    assert.deepEqual([result.status, result.body.items.length], [200, count], query);
  }

  assert.equal((await call('PATCH', `/novels/${novel.id}/library-entry`, { status: 'on_hold' })).status, 200);
  assert.equal((await entry()).status, 'on_hold');
  assert.equal((await call('PATCH', `/novels/${novel.id}/library-entry`, { status: 'nope' })).status, 400);
});
