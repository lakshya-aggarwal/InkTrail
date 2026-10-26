import assert from 'node:assert/strict';
import test from 'node:test';
import { createAdapterRegistry } from '../../src/sources/adapter-registry.js';
import {
  canonicalizeIqiyiBookUrl,
  canonicalizeIqiyiUrl,
  createIqiyiAdapter,
  parseIqiyiChapterHtml
} from '../../src/sources/iqiyi-adapter.js';

const bookUrl = 'https://wenxue.iqiyi.com/book/detail-18l2h07jzl.html';
const chapterOne = 'https://wenxue.iqiyi.com/book/reader-18l2h07jzl-18l1pvqx7b.html';
const chapterTwo = 'https://wenxue.iqiyi.com/book/reader-18l2h07jzl-18l1pvqwxn.html';

function htmlResponse(html) {
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function catalogPage(entries, pages = '') {
  return `<dl class="catalog-list">${entries.map(({ id, title }) => `<div class="catalog-chapter" data-chapter-id="${id}"><a href="//wenxue.iqiyi.com/book/reader-18l2h07jzl-${id}.html">${title}</a></div>`).join('')}</dl>${pages}`;
}

test('canonicalizes only the iQiyi reader, catalog, and detail URL shapes', () => {
  assert.equal(canonicalizeIqiyiUrl(`${chapterOne}?tracking=1#reader`), chapterOne);
  assert.equal(canonicalizeIqiyiBookUrl(chapterOne), bookUrl);
  assert.equal(canonicalizeIqiyiBookUrl('https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-2.html'), bookUrl);
  assert.equal(canonicalizeIqiyiUrl('https://example.com/book/reader-18l2h07jzl-18l1pvqx7b.html'), null);
  assert.equal(canonicalizeIqiyiBookUrl('http://wenxue.iqiyi.com/book/detail-18l2h07jzl.html'), null);
});

test('keeps chapter and catalog adapter lookups distinct', () => {
  const adapter = createIqiyiAdapter({ fetch: async () => htmlResponse('') });
  const registry = createAdapterRegistry([adapter]);

  assert.equal(registry.getAdapter(bookUrl), null);
  assert.equal(registry.getCatalogAdapter(bookUrl), adapter);
  assert.equal(registry.getAdapter(chapterOne), adapter);
});

test('fetches every declared catalog page and preserves visible chapter order', async () => {
  const calls = [];
  const adapter = createIqiyiAdapter({
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('-1.html')) return htmlResponse(catalogPage([
        { id: '18l1pvqx7b', title: '第1章 丹帝记忆' },
        { id: '18l1pvqwxn', title: '第2章 卑鄙小人' }
      ], '<a href="//wenxue.iqiyi.com/book/catalog-18l2h07jzl-2.html">2</a>'));
      return htmlResponse(catalogPage([{ id: '18l1pvqx27', title: '锋芒初现' }]));
    }
  });

  const catalog = await adapter.fetchCatalog(bookUrl);

  assert.deepEqual(catalog.entries.map(({ ordinal, externalChapterId }) => ({ ordinal, externalChapterId })), [
    { ordinal: 1, externalChapterId: '18l1pvqx7b' },
    { ordinal: 2, externalChapterId: '18l1pvqwxn' },
    { ordinal: 3, externalChapterId: '18l1pvqx27' }
  ]);
  assert.deepEqual(calls.map(({ url }) => url), [
    'https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-1.html',
    'https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-2.html'
  ]);
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.headers['user-agent'], 'Googlebot/2.1 (+http://www.google.com/bot.html)');
});

test('finds one requested catalog chapter without fetching unrelated pages', async () => {
  const calls = [];
  const adapter = createIqiyiAdapter({
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith('-1.html')) return htmlResponse(catalogPage([
        { id: '18l1pvqx7b', title: '第1章 丹帝记忆' },
        { id: '18l1pvqwxn', title: '第2章 卑鄙小人' }
      ], '<a href="//wenxue.iqiyi.com/book/catalog-18l2h07jzl-2.html">2</a><a href="//wenxue.iqiyi.com/book/catalog-18l2h07jzl-3.html">3</a>'));
      return htmlResponse(catalogPage([
        { id: '18l1pvqx27', title: '第3章 锋芒初现' },
        { id: '18l1pvqx28', title: '第4章 再进一步' }
      ]));
    }
  });

  const entry = await adapter.fetchCatalogEntry(bookUrl, 3);

  assert.equal(entry.sourceUrl, 'https://wenxue.iqiyi.com/book/reader-18l2h07jzl-18l1pvqx27.html');
  assert.deepEqual(calls, [
    'https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-1.html',
    'https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-2.html'
  ]);
});

test('accepts only a canonical same-page catalog redirect', async () => {
  const calls = [];
  const adapter = createIqiyiAdapter({
    fetch: async (url) => {
      calls.push(url);
      if (calls.length === 1) return new Response('', { status: 302, headers: { location: `${url}?tracking=1` } });
      return htmlResponse(catalogPage([{ id: '18l1pvqx7b', title: '第1章 丹帝记忆' }]));
    }
  });

  const catalog = await adapter.fetchCatalog(bookUrl);

  assert.equal(catalog.entries.length, 1);
  assert.deepEqual(calls, [
    'https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-1.html',
    'https://wenxue.iqiyi.com/book/catalog-18l2h07jzl-1.html'
  ]);
});

test('parses a public Chinese chapter and its reader navigation without accepting boilerplate', () => {
  const chapter = parseIqiyiChapterHtml(`
    <strong class="reader-chapter-tit">第1章 丹帝记忆</strong>
    <div class="reader-article"><p>第一段中文故事。<p>第二段中文故事。</div>
    <a id="prevChpater" href="//wenxue.iqiyi.com/book/reader-18l2h07jzl-previous.html"></a>
    <a id="nextChpater" href="//wenxue.iqiyi.com/book/reader-18l2h07jzl-18l1pvqwxn.html"></a>
  `, chapterOne);

  assert.equal(chapter.title, '第1章 丹帝记忆');
  assert.deepEqual(chapter.paragraphs, ['第一段中文故事。', '第二段中文故事。']);
  assert.equal(chapter.nextSourceUrl, chapterTwo);
  assert.equal(chapter.previousSourceUrl, 'https://wenxue.iqiyi.com/book/reader-18l2h07jzl-previous.html');
});

test('discovers only a title-alias-matched trusted candidate at the requested ordinal', async () => {
  const adapter = createIqiyiAdapter({
    fetch: async () => htmlResponse(catalogPage([{ id: '18l1pvqx7b', title: '第1章 丹帝记忆' }])),
    candidateIdentities: [{
      bookUrl,
      novelTitle: '九星霸体诀',
      novelTitleAliases: ['nine star hegemon body arts'],
      chapterTitleAliases: { '18l1pvqx7b': ['memories of a pill god'] }
    }]
  });

  const candidates = await adapter.discoverCatalogCandidates({ novelTitle: 'nine star hegemon body arts' }, 1);

  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].adapter, 'iqiyi-catalog-v1');
  assert.deepEqual(candidates[0].chapterTitleAliases, ['memories of a pill god']);
});
