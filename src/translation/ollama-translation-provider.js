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
const MAX_TITLE_CHARS = 500;
// Ollama's default context window is small enough to silently cut a long chapter's prompt; every call uses the same size so the
// model is not reloaded between translation and repair calls.
const NUM_CTX = 12_288;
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
        semanticScope: optionalText(entry.semanticScope, 'memory semanticScope', MAX_MEMORY_FIELD_CHARS),
        gender: entry.gender === 'female' || entry.gender === 'male' ? entry.gender : null
      };
    });
}

export function shapeTranslationContext(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    fail('translation input is invalid');
  }
  return {
    originalChinese: requireText(input.originalChinese, 'originalChinese', MAX_SOURCE_CHARS),
    verifiedMemory: normalizeMemory(input.verifiedMemory),
    // Only the end of an over-long paragraph is kept: it is continuity, and a long paragraph must not fail the next chapter.
    storyContext: requireArray(input.storyContext, 'storyContext').slice(-MAX_CONTEXT_ITEMS).map((item) => requireText(typeof item === 'string' ? item.slice(-MAX_CONTEXT_CHARS) : item, 'storyContext item', MAX_CONTEXT_CHARS)),
    styleNotes: optionalText(input.styleNotes, 'styleNotes', MAX_STYLE_NOTES_CHARS),
    chapterTitle: optionalText(input.chapterTitle, 'chapterTitle', MAX_TITLE_CHARS)
  };
}

// Rules every novel gets, from the legacy reader's prompt. A novel's own terms (realms, sects, its 神/圣 usage) belong in its style notes.
const BASE_RULES = [
  'You are an expert Chinese webnovel translator specializing in Xianxia and Xuanhuan literature.',
  'Translate the Chinese webnovel source into fluent, immersive English prose.',
  'Preserve plot details, names, cultivation terms, and source paragraph boundaries.',
  'Return exactly one English paragraph for every numbered source segment.',
  'Never merge paragraphs: when a sentence continues into the next numbered segment, still translate each segment separately under its own number.',
  '',
  'Names and entities:',
  "- Personal names: romanize every name a character is called by, including nicknames and pet names, using capitalized Hanyu Pinyin of exactly the characters written (小胖子 -> Xiao Pangzi, 老黑 -> Lao Hei). Never translate a name into English words (never 'Maple Leaf' for 枫叶 or 'Little Fatty' for 小胖子).",
  '- Brother/elder forms of address keep the pinyin of the name they are built on (潇洒哥 -> Brother Xiaosa, 枫叶兄 -> Brother Fengye). Never give a character a surname or number that is not in the Chinese, and never reuse another memory character\'s name for an unknown one.',
  '- Titles and epithets that are not used as names are translated by meaning (枪王 -> Spear King, 剑圣 -> Sword Saint).',
  '- Only personal names use pinyin. Places, sects, factions, formations, artifacts, techniques and cultivation realms are translated into English by meaning.',
  '',
  'Honorifics (never mix them up):',
  "- 大人 is 'Lord', 'Milord', 'Excellency' or 'Sir' by context, never 'adult'. 前辈 Senior; 晚辈/后辈 Junior; 长老 Elder; 长辈 Elders; 老祖/始祖 Ancestor or Patriarch; 宗主/掌门 Sect Master; 师兄/师姐 Senior Brother/Senior Sister; 师弟/师妹 Junior Brother/Junior Sister.",
  '',
  'Numbers, idioms and memory:',
  '- 万 is 10,000 and 亿 is 100,000,000 (五万 = 50,000; 十二万八千 = 128,000; 两亿 = 200 million). Keep digits that are already in the source exactly.',
  '- Translate idioms (成语) and metaphors by meaning, not word for word.',
  '- Write English only. Never leave Chinese characters in the translation.',
  '- Use verified novel memory exactly when its source term appears. A memory term applies only where the Chinese uses it as that term; the same characters inside another word keep their ordinary meaning.',
  '- A memory entry marked female or male is a character of that gender: always refer to that character with she/her or he/him, including where the Chinese uses no pronoun.'
];

const memoryLine = (entry) => {
  const labels = [entry.semanticScope, entry.gender].filter(Boolean);
  return `- ${entry.sourceTerm}: ${entry.preferredRendering}${labels.length ? ` (${labels.join(', ')})` : ''}`;
};

export function buildTranslationPrompt(input) {
  const { originalChinese, verifiedMemory, storyContext, styleNotes, chapterTitle } = shapeTranslationContext(input);
  const sourceSegments = originalChinese.split(/\n\s*\n/).map((segment) => segment.trim()).filter(Boolean);
  if (sourceSegments.length === 0 || sourceSegments.length > MAX_SOURCE_SEGMENTS) {
    fail('originalChinese is invalid');
  }
  return [
    ...BASE_RULES,
    ...(styleNotes ? ['', 'Style and terminology notes for this novel:', styleNotes] : []),
    '',
    'Verified novel memory:',
    verifiedMemory.length === 0 ? '(none)' : verifiedMemory.map(memoryLine).join('\n'),
    '',
    ...(storyContext.length === 0 ? [] : ['Story so far (the English just before this text, for continuity of names and pronouns; do not translate or repeat it):', storyContext.map((item) => `> ${item}`).join('\n'), '']),
    ...(chapterTitle ? ["Chapter title (put its English in \"title\" as 'Chapter N: Title', taking N from 第N章):", normalizeChineseNumbers(chapterTitle), ''] : []),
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

function parseTranslationResponse(body, { withTitle = false } = {}) {
  let payload;
  let translation;
  try {
    payload = JSON.parse(body);
    translation = JSON.parse(payload.response);
  } catch {
    fail('Ollama translation response is invalid');
  }
  if (payload === null || typeof payload !== 'object' || typeof payload.response !== 'string' || translation === null || typeof translation !== 'object' || Array.isArray(translation) || !Array.isArray(translation.paragraphs) || translation.paragraphs.length > MAX_RESPONSE_PARAGRAPHS || Object.keys(translation).some((key) => key !== 'paragraphs' && !(withTitle && key === 'title')) || (translation.title !== undefined && (typeof translation.title !== 'string' || translation.title.length > MAX_TITLE_CHARS)) || translation.paragraphs.some((paragraph) => typeof paragraph !== 'string' || paragraph.length > MAX_RESPONSE_PARAGRAPH_CHARS)) {
    fail('Ollama translation response is invalid');
  }
  const title = typeof translation.title === 'string' && translation.title.trim() ? translation.title.trim() : null;
  return { paragraphs: translation.paragraphs.map((paragraph) => paragraph.trim()), ...(withTitle ? { title } : {}) };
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

// The legacy reader's name-learning prompt: proper nouns in a chapter that the novel's memory does not have yet.
const FEEDBACK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['accepted', 'summary', 'corrections', 'terms'],
  properties: {
    accepted: { type: 'boolean' },
    summary: { type: 'string' },
    corrections: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['source', 'from', 'to', 'reason'],
        properties: { source: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, reason: { type: 'string' } }
      }
    },
    terms: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['source', 'translation', 'type', 'note', 'gender'],
        properties: {
          source: { type: 'string' }, translation: { type: 'string' }, type: { type: 'string' }, note: { type: 'string' },
          gender: { type: 'string', enum: ['male', 'female', ''] }
        }
      }
    }
  }
};
const FEEDBACK_CONTEXT_PARAGRAPHS = 14;

// Paragraph numbers are 1-based, as the reader numbers them. Picked paragraphs bring their neighbours, because a
// pronoun often depends on the sentence next to it; without picks, paragraphs sharing a word with the feedback are sent.
export function feedbackContext(chapter, feedback, picked = []) {
  const count = chapter.paragraphs.length;
  let positions;
  if (picked.length > 0) {
    positions = [...new Set(picked.flatMap((n) => [n - 1, n, n + 1]))].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b);
  } else {
    const words = String(feedback).toLowerCase().match(/[a-z]{4,}/g) ?? [];
    positions = chapter.paragraphs
      .map((paragraph, at) => [paragraph, at + 1])
      .filter(([paragraph]) => words.some((word) => `${paragraph.source} ${paragraph.translation}`.toLowerCase().includes(word)))
      .map(([, position]) => position)
      .slice(0, FEEDBACK_CONTEXT_PARAGRAPHS);
    if (positions.length === 0) positions = chapter.paragraphs.slice(0, FEEDBACK_CONTEXT_PARAGRAPHS).map((_, at) => at + 1);
  }
  return positions
    .map((position) => `${position}. Chinese: ${chapter.paragraphs[position - 1].source}\nEnglish: ${chapter.paragraphs[position - 1].translation}`)
    .join('\n\n');
}

export function buildFeedbackPrompt(chapter, feedback, picked = []) {
  return [
    'You verify Chinese-to-English webnovel translation feedback.',
    'Accept the feedback only if the Chinese source and webnovel context support it.',
    'For sect relationships, translate 师弟 as junior brother, 师妹 as junior sister, 师兄 as senior brother, and 师姐 as senior sister. These are not blood relatives unless the source says so.',
    'Return corrections as exact English text replacements: copy from character for character out of the English shown below, including punctuation, and keep it a short phrase with enough surrounding words that it only matches where the change is wanted.',
    'Set source to one Chinese term (2 to 12 characters) that appears in the paragraphs the change applies to, never a whole sentence. The replacement then only applies to paragraphs containing that term.',
    'Keep names and terms as they are already translated unless the feedback asks to change them.',
    'Return terms for glossary memory when a Chinese term should consistently map to an English phrase.',
    'When the feedback states a character\'s gender, the terms list MUST contain that character, even if the English already uses the right pronouns and no correction is needed: source is the Chinese name as written in the Chinese text, translation is the English name exactly as it already appears in the English text (do not change the name), type is name, and gender is male or female. Leave gender empty for every other term.',
    'Do not invent plot facts.',
    ...(picked.length > 0 ? ['', `The reader pointed at paragraphs ${picked.join(', ')}. The feedback is about these; neighbouring paragraphs are shown for context.`] : []),
    '',
    `Feedback: ${feedback}`,
    '',
    `Chapter: ${chapter.title}`,
    '',
    feedbackContext(chapter, feedback, picked)
  ].join('\n');
}

const CONTEXT_CHARACTER = {
  type: 'object', additionalProperties: false, required: ['name', 'cultivationLevel', 'sectAffiliation', 'relationshipToProtagonist'],
  properties: { name: { type: 'string' }, cultivationLevel: { type: 'string' }, sectAffiliation: { type: 'string' }, relationshipToProtagonist: { type: 'string' } }
};
const NOVEL_CONTEXT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['characters', 'location'],
  properties: { characters: { type: 'array', items: CONTEXT_CHARACTER }, location: { type: 'string' } }
};

// The legacy reader's novel-context prompt, without its wiki reference (one hardcoded Fandom page, for one book).
export function buildNovelContextPrompt(chapter, previous) {
  return [
    'Update a compact, spoiler-free quick-reference for this translated webnovel.',
    'Use only the prior context and the current chapter evidence below for story facts.',
    'The prior context ends before this chapter. Never predict or reveal later events.',
    'List every named or clearly identified character who appears or is mentioned in the current chapter.',
    'For each character, provide only current cultivation level, sect affiliation, and relationship to the protagonist.',
    'Write every output field entirely in fluent English. Never output Chinese, Japanese, or Korean characters.',
    'Use established English names when present in the translated text; otherwise romanize names in pinyin. Translate sect names, cultivation ranks, relationships, and locations into English.',
    'Keep each field to a short phrase. Return an empty string when a fact is not established; never guess.',
    'Carry forward a prior cultivation level or sect only if the current chapter does not contradict it.',
    'Set the current location from this chapter. Retain the prior location only if the scene clearly continues there.',
    'Do not write a chapter brief, character biography, plot summary, or extra chapter facts.',
    '',
    `Chapter title: ${chapter.title ?? ''}`,
    '',
    'Prior character facts and location:',
    JSON.stringify(previous),
    '',
    'Current chapter evidence (Chinese source and translated text):',
    JSON.stringify(chapter.paragraphs)
  ].join('\n');
}

export function buildContextFieldsPrompt(fields) {
  return [
    'Translate the provided novel-context field values into fluent English.',
    'Return exactly one translation for every supplied id and do not change the ids.',
    'Translate cultivation ranks, sect names, relationships, and locations by meaning.',
    'For character names, use the established English name if known; otherwise use standard Hanyu Pinyin romanization.',
    'Do not add explanations, facts, or later plot details. Preserve the meaning and concise length.',
    'The translation field must contain English text only, with no Chinese, Japanese, or Korean characters.',
    '',
    JSON.stringify({ fields })
  ].join('\n');
}

export function buildNameLearningPrompt(pairs, known = []) {
  return [
    'Below are pairs of a Chinese paragraph from a xianxia webnovel and its English translation.',
    'List every proper noun in the Chinese that is not in the known list: people (including nicknames and forms of address built on a name, e.g. 潇洒哥, 鹿老八), titles used as a name, places, sects and clans, and named realms, techniques or artifacts.',
    'For each give: chinese (exactly as written in the Chinese); english (exactly the words this translation used for it, or empty if it was left out);',
    'suggested (for a person: capitalized Hanyu Pinyin of exactly the characters, keeping an address form in English, e.g. 潇洒哥 -> Brother Xiaosa, 鹿老八 -> Lu Laoba, 小胖子 -> Xiao Pangzi; for anything else: a short English translation by meaning);',
    'type (name, title, place, sect, or term); gender (male or female for a person when the text makes it clear, otherwise empty).',
    "Skip common words, pronouns, numbers, and generic descriptions such as 'the old man'.",
    `Known (skip these): ${known.join('、') || '(none)'}`,
    '',
    JSON.stringify({ pairs })
  ].join('\n');
}

export function createOllamaTranslationProvider({ fetch = globalThis.fetch, endpoint = DEFAULT_ENDPOINT, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (typeof fetch !== 'function') {
    fail('Ollama fetch client is invalid');
  }
  const url = endpointUrl(endpoint, '/api/generate');
  const modelListUrl = endpointUrl(endpoint, '/api/tags');
  const timeout = timeoutValue(timeoutMs);

  const listAnswer = (answer) => Array.isArray(answer?.items) && answer.items.length <= MAX_RESPONSE_PARAGRAPHS;

  async function generateStructured({ prompt, schema, model: requested, label = 'Ollama repair', valid = listAnswer }) {
    const model = requested === undefined ? MODEL : modelName(requested);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    try {
      let response;
      try {
        response = await fetch(url, {
          method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ model, prompt, stream: false, think: false, format: schema, options: { temperature: 0.1, repeat_penalty: REPEAT_PENALTY, num_predict: REPAIR_MAX_TOKENS, num_ctx: NUM_CTX } })
        });
      } catch {
        fail(controller.signal.aborted ? `${label} timed out` : `${label} request failed`);
      }
      if (!response?.ok) fail(`${label} request was unsuccessful`);
      try {
        const answer = JSON.parse(JSON.parse(await readResponseBody(response, controller.signal)).response);
        if (!valid(answer)) fail(`${label} response is invalid`);
        return answer;
      } catch (error) {
        if (error instanceof TranslationProviderError) throw error;
        fail(`${label} response is invalid`);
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
    // Legacy reader feedback check: does the Chinese support the reader's complaint, and what should change?
    async verifyFeedback(chapter, { feedback, picked = [] }, { model: requested } = {}) {
      const answer = await generateStructured({
        prompt: buildFeedbackPrompt(chapter, feedback, picked),
        model: requested,
        schema: FEEDBACK_SCHEMA,
        label: 'Ollama feedback check',
        valid: (value) => typeof value?.accepted === 'boolean'
      });
      return {
        accepted: answer.accepted,
        summary: String(answer.summary ?? ''),
        corrections: (Array.isArray(answer.corrections) ? answer.corrections : []).filter((item) => item?.from && item.to),
        terms: (Array.isArray(answer.terms) ? answer.terms : [])
          .filter((item) => item?.source && item.translation)
          .map((item) => ({ ...item, gender: item.gender === 'male' || item.gender === 'female' ? item.gender : '' }))
      };
    },
    // Legacy novel context: who is in this chapter and where it takes place, carried forward from the chapter before.
    async buildNovelContext(chapter, previous, { model: requested } = {}) {
      return generateStructured({
        prompt: buildNovelContextPrompt(chapter, previous),
        model: requested,
        schema: NOVEL_CONTEXT_SCHEMA,
        label: 'Ollama novel context',
        valid: (value) => Array.isArray(value?.characters) && typeof value.location === 'string'
      });
    },
    async translateNovelContextFields(fields, { model: requested } = {}) {
      const answer = await generateStructured({
        prompt: buildContextFieldsPrompt(fields),
        model: requested,
        schema: itemsSchema(['id', 'translation'], { id: { type: 'string' }, translation: { type: 'string' } }),
        label: 'Ollama novel context translation'
      });
      return answer.items.filter((item) => typeof item?.id === 'string' && typeof item.translation === 'string');
    },
    async learnNames(pairs, { model: requested, known = [] } = {}) {
      const answer = await generateStructured({
        prompt: buildNameLearningPrompt(pairs, known),
        model: requested,
        schema: itemsSchema(['chinese', 'english', 'suggested', 'type', 'gender'], {
          chinese: { type: 'string' },
          english: { type: 'string' },
          suggested: { type: 'string' },
          type: { type: 'string', enum: ['name', 'title', 'place', 'sect', 'term'] },
          gender: { type: 'string', enum: ['male', 'female', ''] }
        })
      });
      return answer.items;
    },
    async translate(input, { repairTail = true } = {}) {
      const model = input?.model === undefined ? MODEL : modelName(input.model);
      const prompt = buildTranslationPrompt(input);
      // The schema pins the paragraph count so the model cannot give up early with a short list.
      const count = splitSource(input.originalChinese).length;
      const withTitle = typeof input.chapterTitle === 'string' && input.chapterTitle.trim() !== '';
      const paragraphsSchema = { ...translationSchema.properties.paragraphs, minItems: count, maxItems: count };
      const schema = withTitle
        ? { ...translationSchema, required: ['title', 'paragraphs'], properties: { title: { type: 'string', maxLength: MAX_TITLE_CHARS }, paragraphs: paragraphsSchema } }
        : { ...translationSchema, properties: { paragraphs: paragraphsSchema } };
      // A loop inside one paragraph never closes the JSON; capping the output (about twice what a chapter chunk needs, seen
      // at 0.55 tokens per Chinese character) turns a ten-minute hang into a quick invalid answer that the retry handles.
      const numPredict = Math.ceil(input.originalChinese.length * 1.2) + count * 8 + 200 + (withTitle ? 100 : 0);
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
              body: JSON.stringify({ model, prompt, stream: false, think: false, format: schema, options: { temperature: 0.2, repeat_penalty: repeatPenalty, num_predict: numPredict, num_ctx: NUM_CTX } })
            });
          } catch {
            fail(controller.signal.aborted ? 'Ollama translation timed out' : 'Ollama translation request failed');
          }
          if (!response?.ok) {
            fail('Ollama translation request was unsuccessful');
          }
          try {
            const parsed = parseTranslationResponse(await readResponseBody(response, controller.signal), { withTitle });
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
      const { chapterTitle: _title, ...tailInput } = input;
      const tail = await this.translate({
        ...tailInput,
        originalChinese: splitSource(input.originalChinese).slice(firstEmpty).join('\n\n'),
        storyContext: result.paragraphs.slice(Math.max(0, firstEmpty - MAX_CONTEXT_ITEMS), firstEmpty)
      }, { repairTail: false });
      return { ...result, paragraphs: [...result.paragraphs.slice(0, firstEmpty), ...tail.paragraphs] };
    }
  };
}
