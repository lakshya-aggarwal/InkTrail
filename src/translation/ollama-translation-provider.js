import { TranslationProviderError } from '../domain/errors.js';
import { normalizeChineseNumbers } from './numbers.js';
import { PRONOUN_WORDS } from './pronouns.js';

const DEFAULT_ENDPOINT = 'http://127.0.0.1:11434';
const MODEL = 'qwen2.5:72b';
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_SOURCE_CHARS = 64_000;
const MAX_SOURCE_SEGMENTS = 500;
const MAX_CONTEXT_ITEMS = 3;
const MAX_CONTEXT_CHARS = 6_000;
const MAX_MEMORY_ENTRIES = 50;
const MAX_STYLE_NOTES_CHARS = 8_000;
// A repair answer lists a few paragraphs; without a cap a looping one keeps Ollama busy long after our timeout, and every
// later request queues behind it (a 92 minute stall in the first full gate rerun).
const REPAIR_MAX_TOKENS = 3_000;
const REPEAT_PENALTY = 1.0;
const LOOP_RETRY_REPEAT_PENALTY = 1.1;
const MAX_MEMORY_FIELD_CHARS = 500;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_RESPONSE_PARAGRAPHS = 500;
const MAX_RESPONSE_PARAGRAPH_CHARS = 16_000;
const MAX_MODEL_NAME_CHARS = 255;
const MAX_MODELS = 500;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const translationSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['paragraphs'],
  properties: {
    paragraphs: {
      type: 'array',
      maxItems: MAX_RESPONSE_PARAGRAPHS,
      items: { type: 'string', maxLength: MAX_RESPONSE_PARAGRAPH_CHARS }
    }
  }
};

function fail(message) {
  throw new TranslationProviderError(message);
}

function requireText(value, name, limit) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > limit) {
    fail(`${name} is invalid`);
  }
  return value.trim();
}

function optionalText(value, name, limit) {
  if (value === undefined || value === null) {
    return null;
  }
  return requireText(value, name, limit);
}

function requireArray(value, name) {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    fail(`${name} is invalid`);
  }
  return value;
}

function endpointUrl(endpoint, pathname) {
  if (typeof endpoint !== 'string' || endpoint.trim() !== endpoint) {
    fail('Ollama endpoint is invalid');
  }
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      fail('Ollama endpoint must be a loopback HTTP URL');
    }
    return new URL(pathname, url).href;
  } catch (error) {
    if (error instanceof TranslationProviderError) {
      throw error;
    }
    fail('Ollama endpoint is invalid');
  }
}

function modelName(value) {
  const model = requireText(value, 'Ollama model', MAX_MODEL_NAME_CHARS);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(model)) fail('Ollama model is invalid');
  return model;
}

function parseModels(body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    fail('Ollama model list is invalid');
  }
  if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.models) || payload.models.length > MAX_MODELS) {
    fail('Ollama model list is invalid');
  }
  const models = payload.models.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      fail('Ollama model list is invalid');
    }
    return modelName(item.name);
  });
  if (new Set(models).size !== models.length) fail('Ollama model list is invalid');
  return models.sort((left, right) => left.localeCompare(right));
}

function timeoutValue(timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    fail('Ollama timeout is invalid');
  }
  return timeoutMs;
}

function normalizeContext(value) {
  return requireArray(value, 'priorContext')
    .slice(-MAX_CONTEXT_ITEMS)
    .map((item) => requireText(item, 'priorContext item', MAX_CONTEXT_CHARS));
}

function normalizeMemory(value) {
  return requireArray(value, 'verifiedMemory')
    .slice(0, MAX_MEMORY_ENTRIES)
    .map((entry) => {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        fail('verifiedMemory entry is invalid');
      }
      return {
        sourceTerm: requireText(entry.sourceTerm, 'memory sourceTerm', MAX_MEMORY_FIELD_CHARS),
        preferredRendering: requireText(entry.preferredRendering, 'memory preferredRendering', MAX_MEMORY_FIELD_CHARS),
        semanticScope: optionalText(entry.semanticScope, 'memory semanticScope', MAX_MEMORY_FIELD_CHARS)
      };
    });
}

export function shapeTranslationContext(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    fail('translation input is invalid');
  }
  return {
    originalChinese: requireText(input.originalChinese, 'originalChinese', MAX_SOURCE_CHARS),
    priorContext: normalizeContext(input.priorContext),
    verifiedMemory: normalizeMemory(input.verifiedMemory),
    storyContext: requireArray(input.storyContext, 'storyContext').slice(-MAX_CONTEXT_ITEMS).map((item) => requireText(item, 'storyContext item', MAX_CONTEXT_CHARS)),
    styleNotes: optionalText(input.styleNotes, 'styleNotes', MAX_STYLE_NOTES_CHARS)
  };
}

export function buildTranslationPrompt(input) {
  const { originalChinese, priorContext, verifiedMemory, storyContext, styleNotes } = shapeTranslationContext(input);
  const sourceSegments = originalChinese.split(/\n\s*\n/).map((segment) => segment.trim()).filter(Boolean);
  if (sourceSegments.length === 0 || sourceSegments.length > MAX_SOURCE_SEGMENTS) {
    fail('originalChinese is invalid');
  }
  return [
    'Translate the Chinese webnovel source into fluent English prose.',
    'Preserve plot details, names, cultivation terms, and source paragraph boundaries.',
    'Return exactly one English paragraph for every numbered source segment.',
    'Use verified novel memory exactly when its source term appears.',
    'Do not leave Chinese characters in the English translation.',
    'Never merge paragraphs: when a sentence continues into the next numbered segment, still translate each segment separately under its own number.',
    ...(styleNotes ? ['', 'Style and terminology notes for this novel:', styleNotes] : []),
    '',
    'Verified novel memory:',
    verifiedMemory.length === 0 ? '(none)' : verifiedMemory.map((entry) => `- ${entry.sourceTerm}: ${entry.preferredRendering}${entry.semanticScope ? ` (${entry.semanticScope})` : ''}`).join('\n'),
    '',
    ...(storyContext.length === 0 ? [] : ['Story so far (the English just before this text, for continuity of names and pronouns; do not translate or repeat it):', storyContext.map((item) => `> ${item}`).join('\n'), '']),
    'Prior context:',
    priorContext.length === 0 ? '(none)' : priorContext.map((item, index) => `${index + 1}. ${item}`).join('\n\n'),
    '',
    'Source segments:',
    sourceSegments.map((segment, index) => `${index + 1}. ${normalizeChineseNumbers(segment)}`).join('\n\n')
  ].join('\n');
}

function splitSource(text) {
  return text.split(/\n\s*\n/).map((segment) => segment.trim()).filter(Boolean);
}

function readChunk(reader, signal) {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      reader.cancel().catch(() => {});
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', abort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    );
  });
}

async function readResponseBody(response, signal) {
  const contentLength = Number.parseInt(response.headers?.get?.('content-length') ?? '', 10);
  if (Number.isInteger(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    fail('Ollama translation response exceeded the limit');
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
      fail('Ollama translation response exceeded the limit');
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await readChunk(reader, signal);
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        fail('Ollama translation response exceeded the limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function parseTranslationResponse(body) {
  let payload;
  let translation;
  try {
    payload = JSON.parse(body);
    translation = JSON.parse(payload.response);
  } catch {
    fail('Ollama translation response is invalid');
  }
  if (payload === null || typeof payload !== 'object' || typeof payload.response !== 'string' || translation === null || typeof translation !== 'object' || Array.isArray(translation) || !Array.isArray(translation.paragraphs) || translation.paragraphs.length > MAX_RESPONSE_PARAGRAPHS || Object.keys(translation).some((key) => key !== 'paragraphs') || translation.paragraphs.some((paragraph) => typeof paragraph !== 'string' || paragraph.length > MAX_RESPONSE_PARAGRAPH_CHARS)) {
    fail('Ollama translation response is invalid');
  }
  return { paragraphs: translation.paragraphs.map((paragraph) => paragraph.trim()) };
}


// Degenerate output seen once in 20 chapters: URL-escape filler ("%20"), list numbering ("1. ") and stray JSON braces in place of prose.
// A paragraph is corrupt when it has one of these and its Chinese source did not; one numbered line can be a real list, two cannot.
const BROKEN_START = /^\s*[)\]}{]/;
const URL_ESCAPE = /%[0-9A-Fa-f]{2}/;
const LIST_NUMBER = /^\s*\d+\.\s/;
export function corruptParagraphs(paragraphs, sourceSegments) {
  const extra = (pattern, index) => pattern.test(paragraphs[index]) && !pattern.test(sourceSegments[index] ?? '');
  const indexes = paragraphs.map((_, index) => index);
  return indexes.some((index) => extra(URL_ESCAPE, index) || extra(BROKEN_START, index)) || indexes.filter((index) => extra(LIST_NUMBER, index)).length >= 2;
}

const itemsSchema = (required, properties) => ({
  type: 'object', additionalProperties: false, required: ['items'],
  properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required, properties } } }
});

export function buildFragmentTermsPrompt(examples, verifiedMemory = []) {
  const items = [...examples].map(([term, chineseSentence], index) => ({ id: `t${index + 1}`, term, chineseSentence }));
  return {
    items,
    prompt: [
      'Each item is a Chinese term from a webnovel, with the Chinese sentence it appears in.',
      'Give the English for the term alone, as a short phrase. Use the sentence only to pick the right meaning.',
      'Translate names of places, sects, and organizations by meaning. Romanize personal names with Hanyu Pinyin.',
      'Use the glossary when the term is in it. Never include Chinese, Japanese, or Korean characters.',
      '',
      'Glossary:',
      verifiedMemory.length === 0 ? '(none)' : verifiedMemory.map((entry) => `- ${entry.sourceTerm}: ${entry.preferredRendering}`).join('\n'),
      '',
      JSON.stringify({ items })
    ].join('\n')
  };
}

export function buildNumberFixPrompt(items) {
  return [
    'Each item is an English paragraph from a translated Chinese webnovel, with its Chinese source and the numbers the Chinese states.',
    'Wherever the English renders one of those numbers, write it as the figure given (digits with commas, e.g. 108,000).',
    'Change nothing else: not one other word, space, or punctuation mark.',
    '',
    JSON.stringify({ items })
  ].join('\n');
}

export function buildParagraphRewritePrompt(items) {
  return [
    'Each item is an English paragraph from a translated Chinese webnovel that still contains Chinese characters, with its Chinese source paragraph.',
    "Return each English paragraph with every Chinese character replaced by fitting English, fixing any word the Chinese was glued into (e.g. '穿梭ed' -> 'shuttled').",
    'Change nothing else: keep the wording, names, and punctuation of the English paragraph. Never include Chinese, Japanese, or Korean characters.',
    '',
    JSON.stringify({ items: items.map(({ id, source, translation }) => ({ id, chinese: source, english: translation })) })
  ].join('\n');
}

export function createOllamaTranslationProvider({ fetch = globalThis.fetch, endpoint = DEFAULT_ENDPOINT, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (typeof fetch !== 'function') {
    fail('Ollama fetch client is invalid');
  }
  const url = endpointUrl(endpoint, '/api/generate');
  const modelListUrl = endpointUrl(endpoint, '/api/tags');
  const timeout = timeoutValue(timeoutMs);

  async function generateStructured({ prompt, schema, model: requested }) {
    const model = requested === undefined ? MODEL : modelName(requested);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    try {
      let response;
      try {
        response = await fetch(url, {
          method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ model, prompt, stream: false, think: false, format: schema, options: { temperature: 0.1, repeat_penalty: REPEAT_PENALTY, num_predict: REPAIR_MAX_TOKENS } })
        });
      } catch {
        fail(controller.signal.aborted ? 'Ollama repair timed out' : 'Ollama repair request failed');
      }
      if (!response?.ok) fail('Ollama repair request was unsuccessful');
      try {
        const answer = JSON.parse(JSON.parse(await readResponseBody(response, controller.signal)).response);
        if (!Array.isArray(answer?.items) || answer.items.length > MAX_RESPONSE_PARAGRAPHS) fail('Ollama repair response is invalid');
        return answer;
      } catch (error) {
        if (error instanceof TranslationProviderError) throw error;
        fail('Ollama repair response is invalid');
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    provider: 'ollama',
    model: MODEL,
    async listModels() {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);
      try {
        let response;
        try {
          response = await fetch(modelListUrl, { redirect: 'error', signal: controller.signal });
        } catch {
          fail(controller.signal.aborted ? 'Ollama model list timed out' : 'Ollama model list request failed');
        }
        if (!response?.ok) fail('Ollama model list request was unsuccessful');
        return parseModels(await readResponseBody(response, controller.signal));
      } catch (error) {
        if (error instanceof TranslationProviderError) throw error;
        fail(controller.signal.aborted ? 'Ollama model list timed out' : 'Ollama model list is invalid');
      } finally {
        clearTimeout(timeoutId);
      }
    },
    // Repair helpers: small structured calls at a low temperature, used after a translation left Chinese behind.
    async translateFragmentTerms(examples, { model: requested, verifiedMemory = [] } = {}) {
      const { items, prompt } = buildFragmentTermsPrompt(examples, verifiedMemory);
      const answer = await generateStructured({ prompt, model: requested, schema: itemsSchema(['id', 'translation'], { id: { type: 'string' }, translation: { type: 'string' } }) });
      const termsById = new Map(items.map((item) => [item.id, item.term]));
      return new Map(answer.items.filter((reply) => termsById.has(reply.id) && typeof reply.translation === 'string').map((reply) => [termsById.get(reply.id), reply.translation]));
    },
    async decidePronouns(prompt, { model: requested } = {}) {
      const answer = await generateStructured({ prompt, model: requested, schema: itemsSchema(['id', 'refersTo', 'word'], { id: { type: 'integer' }, refersTo: { type: 'string' }, word: { type: 'string', enum: PRONOUN_WORDS } }) });
      return new Map(answer.items.map((item) => [item.id, item.word]));
    },
    async fixNumbers(items, { model: requested } = {}) {
      const answer = await generateStructured({ prompt: buildNumberFixPrompt(items), model: requested, schema: itemsSchema(['id', 'english'], { id: { type: 'string' }, english: { type: 'string' } }) });
      return new Map(answer.items.filter((reply) => typeof reply.english === 'string').map((reply) => [reply.id, reply.english]));
    },
    async rewriteParagraphs(items, { model: requested } = {}) {
      const answer = await generateStructured({ prompt: buildParagraphRewritePrompt(items), model: requested, schema: itemsSchema(['id', 'english'], { id: { type: 'string' }, english: { type: 'string' } }) });
      return new Map(answer.items.filter((reply) => typeof reply.english === 'string').map((reply) => [reply.id, reply.english]));
    },
    async translate(input, { repairTail = true } = {}) {
      const model = input?.model === undefined ? MODEL : modelName(input.model);
      const prompt = buildTranslationPrompt(input);
      // The schema pins the paragraph count so the model cannot give up early with a short list.
      const count = splitSource(input.originalChinese).length;
      const schema = { ...translationSchema, properties: { paragraphs: { ...translationSchema.properties.paragraphs, minItems: count, maxItems: count } } };
      // A loop inside one paragraph never closes the JSON; capping the output (about twice what a chapter chunk needs, seen
      // at 0.55 tokens per Chinese character) turns a ten-minute hang into a quick invalid answer that the retry handles.
      const numPredict = Math.ceil(input.originalChinese.length * 1.2) + count * 8 + 200;
      const attempt = async (repeatPenalty) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);
        try {
          let response;
          try {
            response = await fetch(url, {
              method: 'POST',
              redirect: 'error',
              headers: { 'content-type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({ model, prompt, stream: false, think: false, format: schema, options: { temperature: 0.2, repeat_penalty: repeatPenalty, num_predict: numPredict } })
            });
          } catch {
            fail(controller.signal.aborted ? 'Ollama translation timed out' : 'Ollama translation request failed');
          }
          if (!response?.ok) {
            fail('Ollama translation request was unsuccessful');
          }
          try {
            const parsed = parseTranslationResponse(await readResponseBody(response, controller.signal));
            if (corruptParagraphs(parsed.paragraphs, splitSource(input.originalChinese))) fail('Ollama translation response is invalid');
            return { ...parsed, model };
          } catch (error) {
            if (error instanceof TranslationProviderError) {
              throw error;
            }
            fail(controller.signal.aborted ? 'Ollama translation timed out' : 'Ollama translation response is invalid');
          }
        } finally {
          clearTimeout(timeoutId);
        }
      };
      let result;
      try {
        result = await attempt(REPEAT_PENALTY);
      } catch (error) {
        // With the penalty off the model can fall into a loop Ollama aborts, or return an unusable list (seen once in 20 chapters);
        // both are retried once with a penalty. Timeouts are not: they would only double the wait.
        if (!(error instanceof TranslationProviderError) || !/unsuccessful|response is invalid/.test(error.message)) throw error;
        result = await attempt(LOOP_RETRY_REPEAT_PENALTY);
      }
      const firstEmpty = result.paragraphs.findIndex((paragraph) => paragraph === '');
      if (firstEmpty === -1) return result;
      // The pinned count makes the model pad the end with empty strings when it runs out; a blank run at the tail is
      // translated again on its own (once), a blank anywhere else means the answer cannot be trusted.
      if (!repairTail || firstEmpty === 0 || result.paragraphs.slice(firstEmpty).some((paragraph) => paragraph !== '')) fail('Ollama translation response is invalid');
      const tail = await this.translate({
        ...input,
        originalChinese: splitSource(input.originalChinese).slice(firstEmpty).join('\n\n'),
        storyContext: result.paragraphs.slice(Math.max(0, firstEmpty - MAX_CONTEXT_ITEMS), firstEmpty)
      }, { repairTail: false });
      return { ...result, paragraphs: [...result.paragraphs.slice(0, firstEmpty), ...tail.paragraphs] };
    }
  };
}
