import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { SourceFetchError } from '../../src/domain/errors.js';
import { canonicalizePiaotiaBookUrl, canonicalizePiaotiaUrl, createPiaotiaAdapter } from '../../src/sources/piaotia-adapter.js';

const bookUrl = 'https://www.piaotia.com/html/1/1261/';
const fixture = (name) => readFile(new URL(`../fixtures/piaotia/${name}`, import.meta.url));

// The fixtures are stored GBK-encoded, as the site serves them.
async function fixtureFetch(url) {
  const name = new URL(url).pathname.split('/').at(-1);
  return new Response(await fixture(name), { headers: { 'content-type': 'text/html' } });
}

const adapter = (options = {}) => createPiaotiaAdapter({ fetch: fixtureFetch, minIntervalMs: 0, ...options });

test('canonicalizes Piaotia chapter, list and book page links', () => {
  assert.equal(canonicalizePiaotiaUrl('https://piaotia.com/html/1/1261/582356.html'), 'https://www.piaotia.com/html/1/1261/582356.html');
  assert.equal(canonicalizePiaotiaUrl(`${bookUrl}index.html`), null);
  assert.equal(canonicalizePiaotiaBookUrl('https://www.piaotia.com/html/1/1261/582356.html'), bookUrl);
  assert.equal(canonicalizePiaotiaBookUrl('https://www.piaotia.com/html/1/1261/index.html'), bookUrl);
  assert.equal(canonicalizePiaotiaBookUrl('https://www.piaotia.com/bookinfo/1/1261.html'), bookUrl);
  assert.equal(canonicalizePiaotiaBookUrl('http://www.piaotia.com/html/1/1261/'), null);
  assert.equal(canonicalizePiaotiaUrl('https://example.com/html/1/1261/582356.html'), null);
});

test('reads the GBK catalog in order, numbering a volume wherever chapters restart at 1', async () => {
  const catalog = await adapter().fetchCatalog('https://www.piaotia.com/bookinfo/1/1261.html');
  assert.equal(catalog.site, 'piaotia');
  assert.equal(catalog.canonicalBookUrl, bookUrl);
  assert.equal(catalog.novelTitle, '带着农场混异界');
  assert.deepEqual(catalog.entries.map((entry) => [entry.ordinal, entry.externalChapterId, entry.sourceTitle]), [
    [1, '1/1261/101', '第1卷 第一章 穿了'],
    [2, '1/1261/102', '第1卷 第二章 倒霉的身份'],
    [3, '1/1261/103', '第1卷 第三章 醒了'],
    [4, '1/1261/201', '第2卷 第一章 机阵界！'],
    [5, '1/1261/202', '第2卷 第二章 新的开始']
  ]);
  assert.equal(catalog.entries[3].sourceUrl, `${bookUrl}201.html`);
});

test('reads a GBK chapter without its repeated heading and with its neighbours', async () => {
  const chapter = await adapter().fetchChapter(`${bookUrl}102.html`);
  assert.equal(chapter.title, '第一卷 第二章 倒霉的身份');
  assert.equal(chapter.externalNovelId, '1/1261');
  assert.equal(chapter.externalChapterId, '1/1261/102');
  assert.equal(chapter.novelSourceUrl, bookUrl);
  assert.deepEqual(chapter.paragraphs, [
    '赵海在晕过去的那一刹那，一段不属于他的记忆突然出现在脑海里。',
    '他成了一个被家族放逐的倒霉少爷。',
    '“少爷，您醒了？”门外传来一个声音。'
  ]);
  assert.equal(chapter.previousSourceUrl, `${bookUrl}101.html`);
  assert.equal(chapter.nextSourceUrl, `${bookUrl}103.html`);
});

test('treats a link back to the chapter list as no neighbour', async () => {
  const first = await adapter().fetchChapter(`${bookUrl}101.html`);
  const last = await adapter().fetchChapter(`${bookUrl}202.html`);
  assert.equal(first.previousSourceUrl, null);
  assert.equal(last.nextSourceUrl, null);
});

test('spaces requests so the site is not hammered', async () => {
  const waits = [];
  const spaced = adapter({ minIntervalMs: 500, wait: async (ms) => { waits.push(ms); } });
  await Promise.all([spaced.fetchChapter(`${bookUrl}101.html`), spaced.fetchChapter(`${bookUrl}102.html`)]);
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 0 && waits[0] <= 500);
});

test('reports unreadable pages as source failures', async () => {
  const broken = createPiaotiaAdapter({ fetch: async () => new Response('<html>no content</html>', { headers: { 'content-type': 'text/html' } }), minIntervalMs: 0 });
  await assert.rejects(broken.fetchChapter(`${bookUrl}101.html`), SourceFetchError);
  await assert.rejects(broken.fetchCatalog(bookUrl), SourceFetchError);
});

test('reads chapter numbers written in digits or Chinese numerals', async () => {
  const { titleChapterNumber } = await import('../../src/sources/chapter-number.js');
  assert.equal(titleChapterNumber('第2491章 神光海'), 2491);
  assert.equal(titleChapterNumber('第三千二百七十三章 见面'), 3273);
  assert.equal(titleChapterNumber('第一卷 第二章 倒霉的身份'), 2);
  assert.equal(titleChapterNumber('第一〇一章'), 101);
  assert.equal(titleChapterNumber('序章'), null);
});
