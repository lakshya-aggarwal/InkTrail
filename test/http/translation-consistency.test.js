import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { TranslationProviderError } from '../../src/domain/errors.js';
import { startTestApp } from '../support/http.js';

let app;
const chapterUrl = 'https://www.kujiang.com/book/9/906595';
const fixturePath = new URL('../fixtures/kujiang/chapter.html', import.meta.url);

async function fixtureFetch() {
  return new Response(await readFile(fixturePath, 'utf8'), {
    headers: { 'content-type': 'text/html' }
  });
}

beforeEach(async () => {
  app = await startTestApp({ fetch: fixtureFetch });
});

afterEach(async () => {
  await app.close();
});

async function requestJson(method, path, body) {
  const response = await app.request(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

async function sourceChapter() {
  const novel = await requestJson('POST', '/api/v1/novels', { title: 'Ink Trail' });
  const imported = await requestJson('POST', `/api/v1/novels/${novel.body.id}/source-chapters`, {
    sourceUrl: chapterUrl,
    chapterNumber: 7
  });
  return { novel, chapter: imported.body.chapter };
}

test('translation and verified memory routes expose stable contracts', async () => {
  const { novel, chapter } = await sourceChapter();
  const translation = await requestJson('POST', `/api/v1/novels/${novel.body.id}/chapters/7/translations`);

  assert.equal(translation.status, 201);
  assert.deepEqual(Object.keys(translation.body).sort(), ['findings', 'revision']);
  assert.equal(translation.body.revision.chapterId, chapter.id);
  assert.equal(translation.body.revision.provider, 'fixture');
  assert.deepEqual(translation.body.findings, []);

  const memory = await requestJson('GET', `/api/v1/novels/${novel.body.id}/verified-memory`);
  assert.deepEqual(memory, { status: 200, body: { items: [] } });
});

test('translation routes map missing sourced chapters and provider failures without provider leaks', async () => {
  const novel = await requestJson('POST', '/api/v1/novels', { title: 'Ink Trail' });
  const missing = await requestJson('POST', `/api/v1/novels/${novel.body.id}/chapters/7/translations`);
  assert.deepEqual(missing, {
    status: 404,
    body: { error: { code: 'not_found', message: 'sourced chapter not found', retryable: false, resourceId: '7' } }
  });

  await app.close();
  app = await startTestApp({
    fetch: fixtureFetch,
    translationProvider: {
      provider: 'fixture',
      model: 'fixture-model',
      async translate() {
        throw new TranslationProviderError('prompt: secret source; raw provider body');
      }
    }
  });
  const { novel: sourcedNovel } = await sourceChapter();
  const failure = await requestJson('POST', `/api/v1/novels/${sourcedNovel.body.id}/chapters/7/translations`);
  assert.deepEqual(failure, {
    status: 502,
    body: { error: { code: 'translation_provider_failed', message: 'Translation provider could not complete the request', retryable: true } }
  });
});

test('feedback check route preserves validation, not-found, and conflict envelopes', async () => {
  const { novel } = await sourceChapter();
  const path = (number) => `/api/v1/novels/${novel.body.id}/chapters/${number}/feedback-checks`;
  const invalid = await requestJson('POST', path(7), { feedback: '   ' });
  const missingNovel = await requestJson('POST', '/api/v1/novels/missing/chapters/7/feedback-checks', { feedback: 'Fix it' });
  const missingChapter = await requestJson('POST', path(8), { feedback: 'Fix it' });
  const untranslated = await requestJson('POST', path(7), { feedback: 'Fix it' });

  assert.deepEqual(invalid, {
    status: 400,
    body: { error: { code: 'validation_error', message: 'feedback must be 1 to 2000 characters', retryable: false } }
  });
  assert.equal(missingNovel.status, 404);
  assert.equal(missingNovel.body.error.code, 'not_found');
  assert.equal(missingChapter.status, 404);
  assert.equal(missingChapter.body.error.code, 'not_found');
  assert.deepEqual(untranslated, {
    status: 409,
    body: { error: { code: 'conflict', message: 'this chapter has no English to check yet', retryable: false } }
  });
});
