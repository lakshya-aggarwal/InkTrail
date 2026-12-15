import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/app.js';

const book = 'https://www.piaotia.com/html/1/1261/';
const extraChapter = `<html><body><H1><a href="https://www.piaotia.com/bookinfo/1/1261.html">带着农场混异界</a> 第二卷 第三章 再会</H1>
<div class="toplink"><a href="202.html">上一章</a><a href="./">返回目录</a><a href="index.html">下一章</a></div><br>
&nbsp;&nbsp;&nbsp;&nbsp;赵海又一次见到了老朋友。<br /><br />&nbsp;&nbsp;&nbsp;&nbsp;两人相视一笑。
</div><div class="bottomlink"></div></body></html>`;

const utf8 = (body) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const iqiyiChapter = (id) => `https://wenxue.iqiyi.com/book/reader-18l2h07jzl-${id}.html`;

// Kujiang serves its saved fixture pages; iQiyi a two-chapter list whose last entry carries no chapter number.
async function otherSites(url) {
  if (url === 'https://www.kujiang.com/book/9/catalog') return utf8(await readFile(new URL('../fixtures/kujiang/catalog.html', import.meta.url), 'utf8'));
  if (url === 'https://www.kujiang.com/book/9') return utf8(await readFile(new URL('../fixtures/kujiang/book.html', import.meta.url), 'utf8'));
  if (/^https:\/\/www\.kujiang\.com\/book\/9\/\d+$/.test(url)) return utf8(await readFile(new URL('../fixtures/kujiang/chapter.html', import.meta.url), 'utf8'));
  if (url.startsWith('https://wenxue.iqiyi.com/book/catalog-18l2h07jzl')) {
    return utf8(`<dl class="catalog-list">${[['18l1pvqx7b', '第1章 丹帝记忆'], ['18l1pvqx27', '锋芒初现']].map(([id, title]) => `<div class="catalog-chapter" data-chapter-id="${id}"><a href="//wenxue.iqiyi.com/book/reader-18l2h07jzl-${id}.html">${title}</a></div>`).join('')}</dl>`);
  }
  if (url.startsWith('https://wenxue.iqiyi.com/book/reader-18l2h07jzl-')) return utf8('<strong class="reader-chapter-tit">锋芒初现</strong><div class="reader-article"><p>第一段中文故事。</p></div>');
  return null;
}

async function startApp(t, { grown = () => false, translationProvider = { provider: 'fake', model: 'fake', async translate() { throw new Error('unused'); } } } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-links-'));
  const fixtureFetch = async (url) => {
    const other = await otherSites(String(url));
    if (other) return other;
    const name = new URL(url).pathname.split('/').at(-1) || 'index.html';
    if (name === '203.html') return new Response(extraChapter, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    let body = await readFile(new URL(`../fixtures/piaotia/${name}`, import.meta.url));
    if (name === 'index.html' && grown()) {
      // The grown list gains one chapter; the GBK bytes for its link are spliced in before the closing list tag.
      const text = new TextDecoder('gbk').decode(body).replace('</ul></div>', '<li><a href="203.html">第三章 再会</a></li></ul></div>');
      return new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    return new Response(body, { headers: { 'content-type': 'text/html' } });
  };
  const app = await createApp({ databasePath: join(directory, 'inktrail.sqlite'), fetch: fixtureFetch, piaotiaOptions: { minIntervalMs: 0 }, translationProvider });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const chapterNumbers = async (novelId) => {
    const numbers = [];
    for (let number = 1; number <= 20; number += 1) if ((await call('GET', `/novels/${novelId}/chapters/${number}`)).status === 200) numbers.push(number);
    return numbers;
  };
  const waitForImport = async (novelId) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const { body } = await call('GET', `/jobs?novelId=${novelId}`);
      if (body.items.length > 0 && body.items.every((job) => !['queued', 'running', 'retrying'].includes(job.state))) return body.items;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('import did not finish');
  };
  return { call, chapterNumbers, waitForImport };
}

test('a Chinese chapter link creates the novel, opens that chapter and imports the rest', { timeout: 30_000 }, async (t) => {
  const { call, chapterNumbers, waitForImport } = await startApp(t);
  const opened = await call('POST', '/links', { url: `${book}102.html` });
  assert.equal(opened.status, 201);
  assert.equal(opened.body.chapterNumber, 2);
  assert.equal(opened.body.importing, 4);
  const novel = (await call('GET', `/novels/${opened.body.novelId}`)).body;
  assert.equal(novel.title, '带着农场混异界');
  const chapter = (await call('GET', `/novels/${opened.body.novelId}/chapters/2`)).body;
  assert.equal(chapter.title, '第一卷 第二章 倒霉的身份');
  assert.ok(chapter.originalText.startsWith('赵海在晕过去的那一刹那'));

  await waitForImport(opened.body.novelId);
  assert.deepEqual(await chapterNumbers(opened.body.novelId), [1, 2, 3, 4, 5]);

  // The same book again opens the same novel instead of making a second one.
  const again = await call('POST', '/links', { url: `${book}201.html` });
  assert.deepEqual([again.status, again.body.novelId, again.body.chapterNumber, again.body.importing], [200, opened.body.novelId, 4, 0]);
  assert.equal((await call('GET', '/novels')).body.items.length, 1);
});

test('a book link reopens a novel where reading stopped', { timeout: 30_000 }, async (t) => {
  const { call, waitForImport } = await startApp(t);
  const opened = await call('POST', '/links', { url: `${book}index.html` });
  assert.deepEqual([opened.status, opened.body.chapterNumber], [201, 1]);
  await waitForImport(opened.body.novelId);
  await call('PATCH', `/novels/${opened.body.novelId}/reading-progress`, { chapterNumber: 3 });
  const reopened = await call('POST', '/links', { url: 'https://www.piaotia.com/bookinfo/1/1261.html' });
  assert.deepEqual([reopened.status, reopened.body.novelId, reopened.body.chapterNumber], [200, opened.body.novelId, 3]);
});

test('a NovelPing link needs its Chinese source once, then finds later chapters by their numbers', { timeout: 30_000 }, async (t) => {
  const { call, waitForImport } = await startApp(t);
  const unknown = await call('POST', '/links', { url: 'https://novelping.com/book/bringing-the-farm-to-live-in-another-world/chapter-2-bad-luck' });
  assert.deepEqual(unknown.body, { needsSource: true, bookUrl: 'https://novelping.com/book/bringing-the-farm-to-live-in-another-world', suggestedTitle: 'Bringing the Farm to Live in Another World' });

  const paired = await call('POST', '/links', { url: 'https://novelping.com/book/bringing-the-farm-to-live-in-another-world/chapter-2-bad-luck', sourceUrl: `${book}102.html` });
  assert.deepEqual([paired.status, paired.body.chapterNumber], [201, 2]);
  assert.equal((await call('GET', `/novels/${paired.body.novelId}`)).body.title, 'Bringing the Farm to Live in Another World');
  await waitForImport(paired.body.novelId);

  // Volume 2 restarts at 第一章; the anchor at chapter 2 places NovelPing's chapter 1 in volume 1, not volume 2.
  const first = await call('POST', '/links', { url: 'https://novelping.com/book/bringing-the-farm-to-live-in-another-world/chapter-1' });
  assert.deepEqual([first.status, first.body.novelId, first.body.chapterNumber], [200, paired.body.novelId, 1]);
  const third = await call('POST', '/links', { url: 'https://novelping.com/book/bringing-the-farm-to-live-in-another-world/chapter-3' });
  assert.equal(third.body.chapterNumber, 3);
  const missing = await call('POST', '/links', { url: 'https://novelping.com/book/bringing-the-farm-to-live-in-another-world/chapter-90' });
  assert.equal(missing.status, 404);
  assert.match(missing.body.error.message, /paste its Chinese chapter link/);
});

test('a NovelPing link finds a chapter whose source numbering drifted from the reader numbering', { timeout: 30_000 }, async (t) => {
  const { call } = await startApp(t);
  const novel = (await call('POST', '/novels', { title: 'Drifted' })).body;
  // Reader chapter n carries the source title 第(n-2)章, as legacy imports with extra chapters do.
  for (let number = 3; number <= 12; number += 1) {
    await call('POST', `/novels/${novel.id}/chapters`, { chapterNumber: number, title: `第${number - 2}章 标题`, originalText: '正文' });
  }
  const matched = await call('POST', '/links', { url: 'https://novelping.com/book/drifted/chapter-5-a', novelId: novel.id });
  assert.deepEqual([matched.status, matched.body.chapterNumber], [200, 7]);
  // The book is now linked, so its other chapters open without naming the novel.
  const next = await call('POST', '/links', { url: 'https://novelping.com/book/drifted/chapter-6-b' });
  assert.deepEqual([next.body.novelId, next.body.chapterNumber], [novel.id, 8]);
});

test('new source chapters continue the novel numbering, and checking for updates imports them', { timeout: 30_000 }, async (t) => {
  let grown = false;
  const { call, chapterNumbers, waitForImport } = await startApp(t, { grown: () => grown });
  const novel = (await call('POST', '/novels', { title: 'Offset' })).body;
  // The first source chapter sits at reader chapter 10, so later source chapters follow from there.
  assert.equal((await call('POST', `/novels/${novel.id}/source-chapters`, { sourceUrl: `${book}101.html`, chapterNumber: 10 })).status, 201);
  const noCatalog = await call('POST', `/novels/${novel.id}/source-updates`);
  assert.equal(noCatalog.status, 409);

  // The novel already owns this book through its imported chapter, so the book link opens it.
  const linked = await call('POST', '/links', { url: `${book}index.html` });
  assert.deepEqual([linked.status, linked.body.novelId, linked.body.chapterNumber, linked.body.importing], [200, novel.id, 10, 4]);
  const other = (await call('POST', '/novels', { title: 'Other' })).body;
  assert.equal((await call('POST', '/links', { url: `${book}index.html`, novelId: other.id })).status, 409);
  // Chapters a running import has not reached yet are not new chapters.
  assert.equal((await call('POST', `/novels/${novel.id}/source-updates`)).body.newChapters, 0);
  await waitForImport(novel.id);
  assert.deepEqual(await chapterNumbers(novel.id), [10, 11, 12, 13, 14]);

  grown = true;
  const update = await call('POST', `/novels/${novel.id}/source-updates`);
  assert.deepEqual(update.body, { newChapters: 1, importing: 1, chapterCount: 6 });
  await waitForImport(novel.id);
  assert.deepEqual(await chapterNumbers(novel.id), [10, 11, 12, 13, 14, 15]);
  assert.deepEqual((await call('POST', `/novels/${novel.id}/source-updates`)).body, { newChapters: 0, importing: 0, chapterCount: 6 });
});

test('links that no source supports are explained', async (t) => {
  const { call } = await startApp(t);
  const unsupported = await call('POST', '/links', { url: 'https://example.com/book/1' });
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.body.error.message, /Kujiang, iQiyi, Piaotia or NovelPing/);
  assert.equal((await call('POST', '/links', { url: `${book}101.html`, sourceUrl: `${book}102.html` })).status, 400);
  assert.equal((await call('POST', '/links', {})).status, 400);
});

test('a link that cannot be opened leaves no novel behind', { timeout: 30_000 }, async (t) => {
  const { call } = await startApp(t);
  // 203.html exists but the book's chapter list does not show it yet.
  const unlisted = await call('POST', '/links', { url: `${book}203.html` });
  assert.equal(unlisted.status, 404);
  assert.deepEqual((await call('GET', '/novels')).body.items, []);
});

test('Kujiang and iQiyi chapter links open their novels at the pasted chapter', { timeout: 30_000 }, async (t) => {
  const { call } = await startApp(t);
  const kujiang = await call('POST', '/links', { url: 'https://www.kujiang.com/book/9/101?tracking=1' });
  assert.equal(kujiang.status, 201);
  assert.equal(kujiang.body.chapterNumber, 2);
  assert.equal((await call('GET', `/novels/${kujiang.body.novelId}/chapters/2`)).body.title, '第2491章 归途 & 灯火');
  // The same book pasted again opens the existing novel instead of adding another.
  const again = await call('POST', '/links', { url: 'https://www.kujiang.com/book/9/101' });
  assert.deepEqual([again.status, again.body.novelId, again.body.created], [200, kujiang.body.novelId, false]);

  const iqiyi = await call('POST', '/links', { url: iqiyiChapter('18l1pvqx27') });
  assert.equal(iqiyi.status, 201);
  assert.equal(iqiyi.body.chapterNumber, 2);
  assert.equal(iqiyi.body.importing, 1);
});

test('reading a chapter translates it and the next two, importing them if needed', { timeout: 30_000 }, async (t) => {
  const translationProvider = {
    provider: 'fake',
    model: 'fake',
    async translate({ originalChinese }) {
      return { paragraphs: originalChinese.split(/\n\s*\n/).filter(Boolean).map((_, index) => `English ${index + 1}.`), model: 'fake' };
    }
  };
  const { call } = await startApp(t, { translationProvider });
  const opened = await call('POST', '/links', { url: `${book}102.html` });
  const { novelId } = opened.body;
  const started = await call('POST', `/novels/${novelId}/chapters/2/reading`);
  assert.equal(started.status, 202);
  assert.deepEqual(started.body.pending, [2, 3, 4]);
  for (let tries = 0; tries < 100 && (await call('GET', `/novels/${novelId}/reading`)).body.pending.length > 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  for (const number of [2, 3, 4]) assert.match((await call('GET', `/novels/${novelId}/chapters/${number}`)).body.translatedText, /English 1\./, `chapter ${number}`);
  assert.equal((await call('GET', `/novels/${novelId}/reading`)).body.error, null);
  assert.equal((await call('POST', `/novels/${novelId}/chapters/99/reading`)).status, 404);
});
