import assert from 'node:assert/strict';
import test from 'node:test';
import { TranslationProviderError } from '../../src/domain/errors.js';
import {
  buildTranslationPrompt,
  createOllamaTranslationProvider,
  shapeTranslationContext
} from '../../src/translation/ollama-translation-provider.js';

const input = {
  originalChinese: '夜色落在城墙上。\n\n他看见了归来的路。',
  storyContext: ['first', 'second', 'third', 'latest'],
  verifiedMemory: [{ sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'sect ranks' }]
};

function response(paragraphs) {
  return new Response(JSON.stringify({ response: JSON.stringify({ paragraphs }) }), {
    headers: { 'content-type': 'application/json' }
  });
}

test('shapes bounded context and builds a deterministic prompt from verified novel memory', () => {
  assert.deepEqual(shapeTranslationContext(input).storyContext, ['second', 'third', 'latest']);
  const prompt = buildTranslationPrompt(input);

  assert.match(prompt, /师兄: senior brother \(sect ranks\)/);
  assert.doesNotMatch(prompt, /first/);
  assert.match(prompt, /Story so far[^\n]*\n> second\n> third\n> latest/);
  assert.doesNotMatch(prompt, /Prior context/);
  assert.match(prompt, /1\. 夜色落在城墙上。/);
  assert.match(prompt, /2\. 他看见了归来的路。/);
});

test('the built-in rules cover names, honorifics, numbers and gender without any novel-specific realms', () => {
  const prompt = buildTranslationPrompt({ originalChinese: '他来了。' });

  assert.match(prompt, /Hanyu Pinyin/);
  assert.match(prompt, /never 'adult'/);
  assert.match(prompt, /万 is 10,000/);
  assert.match(prompt, /marked female or male/);
  assert.doesNotMatch(prompt, /Qian God|Heavenly Spirit Realm|Style and terminology notes/);
  assert.doesNotMatch(prompt, /Chapter title/);
});

test('labels memory gender and asks for the chapter title only when one is given', () => {
  const prompt = buildTranslationPrompt({
    originalChinese: '林雪笑了。',
    chapterTitle: '第十二章 归来',
    verifiedMemory: [
      { sourceTerm: '林雪', preferredRendering: 'Lin Xue', semanticScope: 'name', gender: 'female' },
      { sourceTerm: '老黑', preferredRendering: 'Lao Hei', gender: 'male' },
      { sourceTerm: '天剑宗', preferredRendering: 'Heavenly Sword Sect', gender: 'unknown' }
    ]
  });

  assert.match(prompt, /- 林雪: Lin Xue \(name, female\)/);
  assert.match(prompt, /- 老黑: Lao Hei \(male\)/);
  assert.match(prompt, /- 天剑宗: Heavenly Sword Sect\n/);
  assert.match(prompt, /Chapter title[^\n]*\n第十二章 归来\n/);
});

test('keeps only the end of an over-long story paragraph instead of failing the chapter', () => {
  const long = `${'甲'.repeat(10)}${'x'.repeat(7_000)}`;
  const [kept] = shapeTranslationContext({ originalChinese: '他来了。', storyContext: [long] }).storyContext;

  assert.equal(kept.length, 6_000);
  assert.ok(long.endsWith(kept));
});

test('requests and returns the English chapter title when the chapter title is given', async () => {
  let body;
  const provider = createOllamaTranslationProvider({
    fetch: async (_url, options) => {
      body = JSON.parse(options.body);
      return new Response(JSON.stringify({ response: JSON.stringify({ title: ' Chapter 12: Return ', paragraphs: ['Night fell over the city wall.', 'He saw the road home.'] }) }));
    }
  });

  const translation = await provider.translate({ ...input, chapterTitle: '第十二章 归来' });

  assert.equal(translation.title, 'Chapter 12: Return');
  assert.deepEqual(body.format.required, ['title', 'paragraphs']);
  await assert.rejects(
    () => createOllamaTranslationProvider({ fetch: async () => new Response(JSON.stringify({ response: JSON.stringify({ title: 'x', paragraphs: ['a', 'b'] }) })) }).translate(input),
    /response is invalid/
  );
});

test('uses a bounded structured Ollama request and returns only translated paragraphs', async () => {
  const calls = [];
  const provider = createOllamaTranslationProvider({
    endpoint: 'http://127.0.0.1:11434',
    fetch: async (url, options) => {
      calls.push({ url, options });
      return response(['Night fell over the city wall.', 'He saw the road home.']);
    }
  });

  assert.deepEqual(await provider.translate(input), { paragraphs: ['Night fell over the city wall.', 'He saw the road home.'], model: 'qwen2.5:72b' });
  assert.equal(provider.provider, 'ollama');
  assert.equal(provider.model, 'qwen2.5:72b');
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/generate');
  const body = JSON.parse(calls[0].options.body);
  assert.deepEqual(Object.keys(body).sort(), ['format', 'model', 'options', 'prompt', 'stream', 'think']);
  assert.equal(body.model, 'qwen2.5:72b');
  assert.equal(body.stream, false);
  assert.equal(body.format.additionalProperties, false);
  assert.deepEqual(body.options, { temperature: 0.2, repeat_penalty: 1, num_predict: Math.ceil(input.originalChinese.length * 1.2) + 2 * 8 + 200, num_ctx: 12_288 });
  assert.equal(body.format.properties.paragraphs.minItems, 2);
  assert.equal(body.format.properties.paragraphs.maxItems, 2);
});

test('lists installed Ollama models and captures a selected model for its translation', async () => {
  const calls = [];
  const provider = createOllamaTranslationProvider({
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'qwen3:30b', size: 1 }, { name: 'qwen3:8b' }] }));
      return response(['Night fell over the city wall.', 'He saw the road home.']);
    }
  });

  assert.deepEqual(await provider.listModels(), ['qwen3:30b', 'qwen3:8b']);
  const translation = await provider.translate({ ...input, model: 'qwen3:8b' });

  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/tags');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(JSON.parse(calls[1].options.body).model, 'qwen3:8b');
  assert.equal(translation.model, 'qwen3:8b');
});

test('rejects redirects before the loopback request can leave Ollama', async () => {
  let request;
  const provider = createOllamaTranslationProvider({
    fetch: async (url, options) => {
      request = { url, options };
      throw new TypeError('redirect rejected');
    }
  });

  await assert.rejects(
    () => provider.translate(input),
    (error) => error instanceof TranslationProviderError && error.message === 'Ollama translation request failed'
  );
  assert.equal(request.url, 'http://127.0.0.1:11434/api/generate');
  assert.equal(request.options.redirect, 'error');
});

test('rejects non-loopback endpoints and maps bad model responses to typed errors without leaking content', async () => {
  assert.throws(() => createOllamaTranslationProvider({ endpoint: 'https://example.com' }), TranslationProviderError);
  const provider = createOllamaTranslationProvider({
    fetch: async () => new Response(JSON.stringify({ response: 'model internal secret' }), { headers: { 'content-type': 'application/json' } })
  });

  await assert.rejects(
    () => provider.translate(input),
    (error) => error instanceof TranslationProviderError && !error.message.includes('secret')
  );
});

test('maps aborted requests to a typed timeout error', async () => {
  const provider = createOllamaTranslationProvider({
    timeoutMs: 1,
    fetch: async (_url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
  });

  await assert.rejects(() => provider.translate(input), (error) => error instanceof TranslationProviderError && error.message === 'Ollama translation timed out');
});

test('retries once with a repeat penalty when the first request is rejected, and puts story context and style notes in the prompt', async () => {
  const bodies = [];
  const provider = createOllamaTranslationProvider({
    fetch: async (url, options) => {
      bodies.push(JSON.parse(options.body));
      return bodies.length === 1 ? new Response('loop', { status: 500 }) : response(['One.', 'Two.']);
    }
  });

  await provider.translate({ ...input, storyContext: ['Ye Wuque drew his sword.'], styleNotes: 'Realms: 真神 True God.' });

  assert.deepEqual(bodies.map((body) => body.options.repeat_penalty), [1, 1.1]);
  assert.match(bodies[0].prompt, /> Ye Wuque drew his sword\./);
  assert.match(bodies[0].prompt, /Realms: 真神 True God\./);
  assert.match(bodies[0].prompt, /Never merge paragraphs/);
});

test('repair helpers map structured Ollama answers back to terms and paragraph ids', async () => {
  let seenOptions;
  const provider = createOllamaTranslationProvider({
    fetch: async (url, options) => {
      seenOptions = JSON.parse(options.body).options;
      const wantsTerms = JSON.parse(options.body).format.properties.items.items.required.includes('translation');
      const items = wantsTerms ? [{ id: 't1', translation: 'Xuantian Sect' }] : [{ id: 'p0', english: 'He shuttled.' }];
      return new Response(JSON.stringify({ response: JSON.stringify({ items }) }));
    }
  });

  assert.deepEqual([...await provider.translateFragmentTerms(new Map([['玄天宗', '他们到达玄天宗。']]))], [['玄天宗', 'Xuantian Sect']]);
  assert.deepEqual([...await provider.rewriteParagraphs([{ id: 'p0', source: '他穿梭。', translation: 'He 穿梭ed.' }])], [['p0', 'He shuttled.']]);
  assert.equal(seenOptions.num_predict, 3000);
});

test('retries once with a repeat penalty when the first answer is unusable', async () => {
  const penalties = [];
  const provider = createOllamaTranslationProvider({
    fetch: async (url, options) => {
      penalties.push(JSON.parse(options.body).options.repeat_penalty);
      return penalties.length === 1 ? new Response(JSON.stringify({ response: '{"paragraphs": ["One."' })) : response(['One.', 'Two.']);
    }
  });

  assert.deepEqual((await provider.translate(input)).paragraphs, ['One.', 'Two.']);
  assert.deepEqual(penalties, [1, 1.1]);
});

test('a blank run at the end of the answer is translated again on its own, and a blank elsewhere is rejected', async () => {
  const sources = [];
  const provider = createOllamaTranslationProvider({
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      sources.push(body.format.properties.paragraphs.minItems);
      return sources.length === 1 ? response(['One.', 'Two.', '']) : response(['Three.']);
    }
  });
  const three = { ...input, originalChinese: '第一段。\n\n第二段。\n\n第三段。' };

  assert.deepEqual((await provider.translate(three)).paragraphs, ['One.', 'Two.', 'Three.']);
  assert.deepEqual(sources, [3, 1]);

  const broken = createOllamaTranslationProvider({ fetch: async () => response(['One.', '', 'Three.']) });
  await assert.rejects(() => broken.translate(three), /response is invalid/);
});

test('an answer with URL-escape filler or numbered list lines is retried, and plain prose is not mistaken for it', async () => {
  for (const bad of [['One.', '%20'], ['1. One.', '2. Two.']]) {
    let calls = 0;
    const provider = createOllamaTranslationProvider({ fetch: async () => response(calls++ === 0 ? bad : ['One.', 'Two.']) });
    assert.deepEqual((await provider.translate(input)).paragraphs, ['One.', 'Two.']);
    assert.equal(calls, 2);
  }

  const single = createOllamaTranslationProvider({ fetch: async () => response(['1. One.', 'Two.']) });
  assert.deepEqual((await single.translate(input)).paragraphs, ['1. One.', 'Two.']);
});
