import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/app.js';

const bookUrl = 'https://www.kujiang.com/book/9';

test('metadata is fetched with provenance, hand edits survive refresh and restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-metadata-'));
  const databasePath = join(directory, 'inktrail.sqlite');
  const page = await readFile(new URL('../fixtures/kujiang/book.html', import.meta.url), 'utf8');
  let modelDown = true;
  let coverUrl = 'https://bs.kjcdn.com/i/fixture/cover.png';
  const requested = [];
  const fetchFake = async (url) => {
    requested.push(String(url));
    if (String(url) === bookUrl) return new Response(page.replace('https://bs.kjcdn.com/i/fixture/cover.png', coverUrl), { headers: { 'content-type': 'text/html' } });
    if (String(url) === `${bookUrl}/catalog`) return new Response('<section class="kjsection-catalog"><a href="/book/9/100">第一章</a></section>', { headers: { 'content-type': 'text/html' } });
    return new Response('png-bytes', { headers: { 'content-type': 'image/png' } });
  };
  const translationProvider = {
    provider: 'fake',
    model: 'fake',
    async translate() {
      if (modelDown) throw new Error('model busy');
      return { paragraphs: ['The youth returns.', 'An unstoppable charge.'] };
    }
  };
  let app;
  let base;
  const start = async () => {
    app = await createApp({ databasePath, fetch: fetchFake, translationProvider });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  };
  await start();
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };

  const { body: novel } = await call('POST', '/novels', { title: 'God of War' });
  const path = `/novels/${novel.id}/metadata`;
  assert.equal((await call('POST', `${path}/refresh`)).status, 409);
  await call('POST', `/novels/${novel.id}/source-catalogs`, { bookUrl });

  const first = (await call('POST', `${path}/refresh`)).body;
  assert.deepEqual(first.fields.author, { value: '测试作者', source: 'kujiang', locked: false });
  assert.equal(first.fields.summary_original.value, '少年归来。\n\n一路狂飙 & 无敌！');
  assert.equal(first.fields.status.value, 'ongoing');
  assert.deepEqual(first.tags, ['Progression', 'Xuanhuan']);
  assert.deepEqual(first.unmappedTags, ['无敌流']);
  assert.equal(first.hasCover, true);
  assert.equal(first.fields.summary_en, undefined);
  assert.match(first.warnings[0], /could not be translated/);

  // Within the cooldown the site is not asked again, but the failed translation is retried.
  modelDown = false;
  const fetches = requested.length;
  const second = (await call('POST', `${path}/refresh`)).body;
  assert.equal(requested.length, fetches);
  assert.deepEqual(second.fields.summary_en, { value: 'The youth returns.\n\nAn unstoppable charge.', source: 'llm-translation', locked: false });

  assert.equal((await call('PATCH', path, { fields: { cover_url: 'x' } })).status, 400);
  await call('PATCH', path, { fields: { author: 'Yi Nian' }, tags: ['Xuanhuan', 'Favourite'] });
  const search = async (q) => (await call('GET', `/library?${new URLSearchParams({ q })}`)).body.items.length;
  for (const query of ['Yi Nian', 'unstoppable', 'favourite', '玄幻']) assert.equal(await search(query), 1, query);

  await app.close();
  await start();
  const database = new (await import('node:sqlite')).DatabaseSync(databasePath);
  database.exec("update novel_metadata set fetched_at = '2020-01-01T00:00:00.000Z' where source = 'kujiang'");
  database.close();
  coverUrl = 'https://evil.example/cover.png';
  const third = (await call('POST', `${path}/refresh`)).body;
  assert.deepEqual(third.fields.author, { value: 'Yi Nian', source: 'manual', locked: true });
  assert.deepEqual(third.tags, ['Favourite', 'Xuanhuan']);
  assert.ok(!requested.includes(coverUrl));
  assert.match(third.warnings[0], /cover/);

  const emptied = (await call('PATCH', path, { tags: [] })).body;
  assert.equal(emptied.tagsLocked, false);
  const expire = new (await import('node:sqlite')).DatabaseSync(databasePath);
  expire.exec("update novel_metadata set fetched_at = '2020-01-01T00:00:00.000Z' where source = 'kujiang'");
  expire.close();
  assert.deepEqual((await call('POST', `${path}/refresh`)).body.tags, ['Progression', 'Xuanhuan']);

  const cleared = (await call('PATCH', path, { fields: { author: '' } })).body;
  assert.equal(cleared.fields.author.value, '测试作者');
  const cover = await fetch(`${base}/novels/${novel.id}/cover`);
  assert.equal(cover.headers.get('content-type'), 'image/png');
});

test('an unknown site tag can be named once and applied', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-tags-'));
  const page = await readFile(new URL('../fixtures/kujiang/book.html', import.meta.url), 'utf8');
  const fetchFake = async (url) => String(url).endsWith('/catalog')
    ? new Response('<section class="kjsection-catalog"><a href="/book/9/100">第一章</a></section>', { headers: { 'content-type': 'text/html' } })
    : new Response(page, { headers: { 'content-type': 'text/html' } });
  const app = await createApp({ databasePath: join(directory, 'inktrail.sqlite'), fetch: fetchFake, translationProvider: { async translate() { return { paragraphs: ['Summary.'] }; } } });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();

  const novel = await post('/novels', { title: 'Tags' });
  await post(`/novels/${novel.id}/source-catalogs`, { bookUrl });
  await post(`/novels/${novel.id}/metadata/refresh`);
  const resolved = await post(`/novels/${novel.id}/metadata/unmapped-tags`, { alias: '无敌流', tag: 'Overpowered' });
  assert.deepEqual(resolved.unmappedTags, []);
  assert.ok(resolved.tags.includes('Overpowered'));
});
