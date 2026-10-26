import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { SourceFetchError, ValidationError } from '../../src/domain/errors.js';
import { canonicalizeNovelPingChapterUrl, createNovelPingExtractor, parseNovelPingEvidenceHtml } from '../../src/sources/novelping-extractor.js';

const chapterUrl = 'https://novelping.com/book/return-of-the-war-god/chapter-2491-shen-guanghai';
const fixturePath = new URL('../fixtures/novelping/chapter.html', import.meta.url);

async function chapterHtml() {
  return readFile(fixturePath, 'utf8');
}

function htmlResponse(html, init = {}) {
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
}

test('canonicalizes only exact NovelPing chapter URLs', () => {
  assert.equal(canonicalizeNovelPingChapterUrl(chapterUrl), chapterUrl);
  for (const url of [
    `${chapterUrl}?tracking=1`, `${chapterUrl}#chapter`, `https://reader:secret@novelping.com/book/return-of-the-war-god/chapter-2491-shen-guanghai`,
    'http://novelping.com/book/return-of-the-war-god/chapter-2491-shen-guanghai', 'https://www.novelping.com/book/return-of-the-war-god/chapter-2491-shen-guanghai',
    'https://novelping.com:443/book/return-of-the-war-god/chapter-2491-shen-guanghai', 'https://novelping.com/book/return-of-the-war-god/chapter-0-shen-guanghai',
    'https://novelping.com/book/return-of-the-war-god/chapter-2491-shen-guanghai/'
  ]) assert.equal(canonicalizeNovelPingChapterUrl(url), null);
});

test('extracts only normalized metadata and a deterministic evidence hash from the fixture', async () => {
  const evidence = parseNovelPingEvidenceHtml(await chapterHtml(), chapterUrl);
  assert.deepEqual(evidence, {
    canonicalNovelPingUrl: chapterUrl,
    novelTitle: 'return of the war god',
    author: 'tian can tu dou',
    chapterNumber: 2491,
    chapterTitle: 'shen guanghai',
    extractorVersion: 'novelping-multisource-v2',
    evidenceHash: 'd503b69b6d9f5de1118f4da9c294780ce4af31b72a213171be0986a92b268650'
  });
  assert.equal(JSON.stringify(evidence).includes('Translated prose'), false);
});

test('uses a strict document-title fallback when current NovelPing pages omit structured metadata', () => {
  const evidence = parseNovelPingEvidenceHtml('<title>Nine Star Hegemon Body Arts \u2013 Chapter 1 Memories of a Pill God | NovelPing</title>', 'https://novelping.com/book/nine-star-hegemon-body-arts/chapter-1');
  assert.equal(evidence.novelTitle, 'nine star hegemon body arts');
  assert.equal(evidence.chapterNumber, 1);
  assert.equal(evidence.chapterTitle, 'memories of a pill god');
  assert.match(evidence.evidenceHash, /^[a-f\d]{64}$/);
});

test('rejects missing, ambiguous, invalid, and URL-mismatched metadata', () => {
  for (const html of [
    '<span data-novel-title>Novel</span><h1 data-chapter-number="2491">Title</h1>',
    '<span data-novel-title>Novel</span><span data-novel-title>Novel Two</span><h1 data-chapter-number="2491" data-chapter-title>Title</h1>',
    '<span data-novel-title>Novel</span><h1 data-chapter-number="0" data-chapter-title>Title</h1>',
    '<span data-novel-title>Novel</span><h1 data-chapter-number="2490" data-chapter-title>Title</h1>'
  ]) assert.throws(() => parseNovelPingEvidenceHtml(html, chapterUrl), ValidationError);
});

test('uses only canonical HTML requests and preserves chapter identity across redirects', async () => {
  const calls = [];
  const extractor = createNovelPingExtractor({
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (calls.length === 1) return htmlResponse('', { status: 302, headers: { location: chapterUrl } });
      return htmlResponse(await chapterHtml());
    }
  });
  await extractor.fetchEvidence(chapterUrl);
  assert.deepEqual(calls.map(({ url }) => url), [chapterUrl, chapterUrl]);
  assert.equal(calls[0].options.headers.accept, 'text/html');
  assert.equal(calls[0].options.redirect, 'manual');

  const unsafe = createNovelPingExtractor({ fetch: async () => htmlResponse('', { status: 302, headers: { location: 'https://novelping.com/book/return-of-the-war-god/chapter-2492' } }) });
  await assert.rejects(() => unsafe.fetchEvidence(chapterUrl), SourceFetchError);
});

test('maps timeout, content type, body limits, and malformed HTML to safe retryable errors', async () => {
  const timeoutExtractor = createNovelPingExtractor({
    fetch: async (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))),
    timeoutMs: 1
  });
  const cases = [
    () => timeoutExtractor.fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => htmlResponse('', { status: 503 }) }).fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => new Response('not html', { headers: { 'content-type': 'text/plain' } }) }).fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => new Response('not html', { headers: { 'content-type': 'application/x-text/html' } }) }).fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => new Response('not html', { headers: { 'content-type': 'text/html; charset' } }) }).fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => new Response('not html', { headers: { 'content-type': 'text/html\u000b; charset=utf-8' } }) }).fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => htmlResponse('x'.repeat(20)), maxBodyBytes: 10 }).fetchEvidence(chapterUrl),
    () => createNovelPingExtractor({ fetch: async () => htmlResponse('<h1 data-chapter-number="2491" data-chapter-title>Title</h1>') }).fetchEvidence(chapterUrl)
  ];
  for (const request of cases) await assert.rejects(request, (error) => error instanceof SourceFetchError && error.retryable === true);
});

test('accepts text/html with valid parameters', async () => {
  const extractor = createNovelPingExtractor({
    fetch: async () => new Response(await chapterHtml(), { headers: { 'content-type': 'TEXT/HTML ; charset="utf-8"; boundary=fixture' } })
  });
  assert.equal((await extractor.fetchEvidence(chapterUrl)).chapterNumber, 2491);
});

test('accepts text/html with tab optional whitespace', async () => {
  const extractor = createNovelPingExtractor({
    fetch: async () => new Response(await chapterHtml(), { headers: { 'content-type': 'text/html\t;\tcharset=utf-8' } })
  });
  assert.equal((await extractor.fetchEvidence(chapterUrl)).chapterNumber, 2491);
});
