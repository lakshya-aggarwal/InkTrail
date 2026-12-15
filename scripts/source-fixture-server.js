import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const sourceUrl = /^https:\/\/www\.kujiang\.com\/book\/[1-9]\d*\/[1-9]\d*$/;
const failedSourceUrl = 'https://www.kujiang.com/book/9/906597';
const catalogUrl = 'https://www.kujiang.com/book/9/catalog';
const novelPingUrl = 'https://novelping.com/book/return-of-the-war-god/chapter-2-lamp-fire';
const unresolvedNovelPingUrl = 'https://novelping.com/book/unknown/chapter-2-lamp-fire';
const retryNovelPingUrl = 'https://novelping.com/book/return-of-the-war-god/chapter-2-retry';
const fixturePath = new URL('../test/fixtures/kujiang/chapter.html', import.meta.url);
const catalogFixturePath = new URL('../test/fixtures/kujiang/catalog.html', import.meta.url);
const novelPingFixturePath = new URL('../test/fixtures/novelping/chapter-2.html', import.meta.url);

async function fixtureFetch(url) {
  const value = String(url);
  if (value === novelPingUrl) {
    return new Response(await readFile(novelPingFixturePath, 'utf8'), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (value === unresolvedNovelPingUrl) {
    return new Response('<main><a data-novel-title>Unknown novel</a><h1 data-chapter-number="2" data-chapter-title>Lamp Fire</h1></main>', {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (value === retryNovelPingUrl) throw new Error('fixture NovelPing fetch failure');
  // Any Piaotia book under /html/1/ serves the same GBK fixture book, so each test can use its own book id.
  const piaotia = /^https:\/\/www\.piaotia\.com\/html\/1\/\d+\/(\d+\.html|index\.html)?$/.exec(value);
  if (piaotia) {
    return new Response(await readFile(new URL(`../test/fixtures/piaotia/${piaotia[1] ?? 'index.html'}`, import.meta.url)), {
      headers: { 'content-type': 'text/html' }
    });
  }
  if (/^https:\/\/wenxue\.iqiyi\.com\/book\/reader-fixture(?:desktop|mobile)-chapter(?:desktop|mobile)\.html$/.test(value)) {
    return new Response('<strong class="reader-chapter-tit">第1章 丹帝记忆</strong><div class="reader-article"><p>第一段中文故事。</p><p>第二段中文故事。</p></div>', {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  const fixtureResolution = /^https:\/\/novelping\.com\/book\/fixture-source-(\d+)\/chapter-2-lamp-fire$/.exec(value);
  if (fixtureResolution) {
    return new Response(`<main><a data-novel-title>Fixture source ${fixtureResolution[1]}</a><h1 data-chapter-number="2" data-chapter-title>Lamp Fire</h1></main>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (/^https:\/\/www\.kujiang\.com\/book\/[1-9]\d*$/.test(value)) {
    // The unknown tag differs per book so parallel browser projects do not resolve each other's.
    const page = await readFile(new URL('../test/fixtures/kujiang/book.html', import.meta.url), 'utf8');
    return new Response(page.replace('无敌流', `无敌流${value.split('/').at(-1)}`), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (value === 'https://bs.kjcdn.com/i/fixture/cover.png') {
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGPQSXkDQQw4WQA0mxLhcUvWMgAAAABJRU5ErkJggg==';
    return new Response(Buffer.from(pixel, 'base64'), { headers: { 'content-type': 'image/png' } });
  }
  if (value === catalogUrl) {
    return new Response(await readFile(catalogFixturePath, 'utf8'), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (/^https:\/\/www\.kujiang\.com\/book\/8(?:101|201|801|802)\/catalog$/.test(value)) {
    const bookId = new URL(value).pathname.split('/')[2];
    return new Response(`<section class="kjsection-catalog"><a href="/book/${bookId}/100">第一章 起程</a><a href="/book/${bookId}/101">第二章 灯火</a></section>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (/^https:\/\/www\.kujiang\.com\/book\/(91|92|93|94)\d*\/catalog$/.test(value)) {
    if (/\/(93|94)\d*\/catalog$/.test(value)) await new Promise((resolve) => setTimeout(resolve, 2_500));
    const bookId = new URL(value).pathname.split('/')[2];
    return new Response(`<section class="kjsection-catalog"><a href="/book/${bookId}/7918">Fixture slow chapter</a></section>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (value === failedSourceUrl) {
    throw new Error('fixture source fetch failure');
  }
  if (/^https:\/\/www\.kujiang\.com\/book\/(95|96)\d*\/catalog$/.test(value)) {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    throw new Error('fixture catalog fetch failure');
  }
  const chapterId = new URL(value).pathname.split('/').at(-1);
  if (chapterId === '7918') await new Promise((resolve) => setTimeout(resolve, 2_500));
  const fixtureMode = chapterId.startsWith('7') ? chapterId.at(-1) : null;
  if (fixtureMode === '6') {
    // A slow chapter long enough to scroll while it translates.
    const paragraphs = Array.from({ length: 40 }, (_, index) => `<p>第${index + 1}段 E2E_SLOW_TRANSLATION</p>`).join('');
    return new Response(`<h1 class="article-title">Long fixture chapter</h1><article class="article-content">${paragraphs}</article>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (fixtureMode === '5') {
    // A chapter with names for name learning to find.
    return new Response('<h1 class="article-title">第五章 相逢</h1><article class="article-content"><p>林雪看着叶无缺。</p><p>天剑宗的弟子来了。</p></article>', {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (fixtureMode === '8' || fixtureMode === '9') {
    const marker = fixtureMode === '8' ? 'E2E_SLOW_TRANSLATION' : 'E2E_UNAVAILABLE_TRANSLATION';
    return new Response(`<h1 class="article-title">Fixture chapter</h1><article class="article-content"><p>测试内容 ${marker}</p></article>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  if (sourceUrl.test(value)) {
    return new Response(await readFile(fixturePath, 'utf8'), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
  throw new Error('fixture source URL is not configured');
}

// What the model would list for the names in fixture chapters (mode 5).
const FIXTURE_NAMES = [
  { chinese: '林雪', english: '', suggested: 'Lin Xue', type: 'name', gender: 'female' },
  { chinese: '叶无缺', english: '', suggested: 'Ye Wuque', type: 'name', gender: 'male' },
  { chinese: '天剑宗', english: '', suggested: 'Heavenly Sword Sect', type: 'sect', gender: '' }
];

const fixtureTranslationProvider = {
  provider: 'fixture',
  model: 'fixture-model',
  async listModels() {
    return ['fixture-large', 'fixture-model'];
  },
  // Rejects feedback that says "reject"; otherwise rewrites the last picked paragraph (or the first), proposes one change
  // the chapter does not contain, and remembers the paragraph's first two characters as a woman's name.
  async verifyFeedback(chapter, { feedback, picked }) {
    if (/reject/i.test(feedback)) return { accepted: false, summary: 'The Chinese does not support this.', corrections: [], terms: [] };
    const paragraph = chapter.paragraphs[(picked.at(-1) ?? 1) - 1];
    const source = paragraph.source.match(/[㐀-鿿]{2}/)?.[0] ?? '';
    return {
      accepted: true,
      summary: 'The source supports this.',
      corrections: [
        { source, from: paragraph.translation, to: `Checked: ${paragraph.translation}`, reason: feedback },
        { source, from: 'English that is not in this chapter', to: 'Anything', reason: feedback }
      ],
      terms: [{ source, translation: 'Fixture Name', type: 'name', note: '', gender: 'female' }]
    };
  },
  // The sect comes back in Chinese, so the follow-up call that puts leftover Chinese into English runs too.
  async buildNovelContext(chapter, previous) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return {
      characters: [
        { name: 'Fixture Hero', cultivationLevel: 'Saint', sectAffiliation: '青云宗', relationshipToProtagonist: 'Protagonist' },
        ...(previous?.characters ?? []).filter((character) => character.name !== 'Fixture Hero')
      ],
      location: previous ? `${previous.location}, further in` : 'Fixture Valley'
    };
  },
  async translateNovelContextFields(fields) {
    return fields.map(({ id }) => ({ id, translation: 'Azure Cloud Sect' }));
  },
  async learnNames(pairs) {
    const chinese = pairs.map((pair) => pair.chinese).join('\n');
    return FIXTURE_NAMES.filter((name) => chinese.includes(name.chinese));
  },
  async translate({ originalChinese, model = 'fixture-model' }) {
    if (originalChinese.includes('E2E_SLOW_TRANSLATION')) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
    }
    if (originalChinese.includes('E2E_UNAVAILABLE_TRANSLATION')) {
      const error = new Error('fixture translation provider unavailable');
      error.retryable = true;
      throw error;
    }
    return {
      paragraphs: originalChinese
        .split(/\n\s*\n/)
        .filter(Boolean)
        .map((_, index) => `Fixture translation ${index + 1}.`),
      model
    };
  }
};

const app = await createApp({
  databasePath: join(mkdtempSync(join(tmpdir(), 'inktrail-source-fixture-')), 'inktrail.sqlite'),
  fetch: fixtureFetch,
  translationProvider: fixtureTranslationProvider,
  runnerOptions: { retryDelayMs: 5 },
  // Saved fixture pages need no polite spacing; it would hold the shared job runner for seconds.
  piaotiaOptions: { minIntervalMs: 0 },
  readingOptions: { retryMs: 5 },
  nameLearningOptions: { idleMs: 50, busyMs: 0 }
});
const port = Number(process.env.PORT ?? 4278);
app.server.listen(port, '127.0.0.1');
await once(app.server, 'listening');
console.log(`InkTrail source fixture server listening on http://127.0.0.1:${port}`);
