import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { applyContextTranslations, charactersInChapter, createNovelContextService, mergeCharacterMemory } from '../../src/context/novel-context-service.js';
import { createServedTextService } from '../../src/corrections/served-text.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { ConflictError } from '../../src/domain/errors.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { buildNovelContextPrompt } from '../../src/translation/ollama-translation-provider.js';
import { createTranslationSettings } from '../../src/translation/translation-settings.js';

const hero = { name: 'Ye Wuque', cultivationLevel: 'Saint', sectAffiliation: '', relationshipToProtagonist: 'Protagonist' };
const elder = { name: 'Elder Mo', cultivationLevel: 'True God', sectAffiliation: 'Sky Sect', relationshipToProtagonist: 'Enemy' };

function setup(answers, options = {}) {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-12-15T00:00:00.000Z');
  const repositories = { chapters: createChapterRepository(database, clock), served: createServedTextService(database) };
  const novel = createNovelRepository(database, clock).createNovel({ title: 'Context' });
  const translate = (number, english) => {
    const chapter = repositories.chapters.getReaderChapter(novel.id, number);
    return repositories.chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: english, provider: 'p', model: 'm', translatedTitle: `Chapter ${number}`, meta: {} });
  };
  for (const [number, english] of [[1, 'Ye Wuque met Elder Mo.'], [2, 'Ye Wuque walked on.'], [3, 'Ye Wuque saw Elder Mo again.']]) {
    repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber: number, title: `第${number}章`, originalText: '叶无缺走了。', sourceUrl: null });
    translate(number, english);
  }
  const calls = [];
  const provider = {
    provider: 'p',
    model: 'm',
    async buildNovelContext(chapter, previous, options) {
      calls.push({ chapter, previous, model: options?.model });
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async translateNovelContextFields(fields) { return fields.map(({ id }) => ({ id, translation: 'Azure Sect' })); }
  };
  const service = createNovelContextService({ database, repositories, provider, clock, idlePollMs: 1, ...options });
  const built = async (chapterNumber) => {
    assert.equal(service.startContext({ novelId: novel.id, chapterNumber }).status, 'waiting');
    while (['waiting', 'building'].includes(service.getContext({ novelId: novel.id, chapterNumber }).status)) await new Promise((resolve) => setImmediate(resolve));
    return service.getContext({ novelId: novel.id, chapterNumber });
  };
  return { database, novel, service, calls, built, translate };
}

test('each chapter carries the context before it, with only the characters it names', async () => {
  const { novel, service, calls, built, database } = setup([
    { characters: [hero, { ...elder, sectAffiliation: '天宗' }], location: 'Sky City' },
    { characters: [{ ...hero, cultivationLevel: '' }], location: 'Sky City road' }
  ]);
  assert.deepEqual(service.getContext({ novelId: novel.id, chapterNumber: 1 }), { status: 'none' });

  const first = await built(1);
  assert.equal(calls[0].previous, null);
  assert.deepEqual(calls[0].chapter.paragraphs, [{ source: '叶无缺走了。', translation: 'Ye Wuque met Elder Mo.' }]);
  assert.deepEqual(first, { status: 'ready', priorChapterNumber: null, context: { characters: [hero, { ...elder, sectAffiliation: 'Azure Sect' }], location: 'Sky City' } });

  assert.equal(calls[0].model, undefined, 'no saved model leaves the default');
  createTranslationSettings(database).update(novel.id, { model: 'novel-model' });
  const second = await built(2);
  assert.equal(calls[1].model, 'novel-model', 'the novel\'s saved model builds its context');
  assert.equal(database.prepare('select generator from chapter_contexts order by prior_chapter_number desc limit 1').get().generator, 'p/novel-model');
  // Elder Mo is not in chapter 2, so only Ye Wuque's earlier facts are sent with it.
  assert.deepEqual(calls[1].previous, { characters: [hero], location: 'Sky City' });
  assert.equal(second.priorChapterNumber, 1);
  const memory = database.prepare('select chapter_number, memory_json from novel_context_memory').get();
  assert.equal(memory.chapter_number, 2);
  assert.deepEqual(JSON.parse(memory.memory_json), [hero, { ...elder, sectAffiliation: 'Azure Sect' }], 'an empty fact keeps the earlier one');
  assert.equal(service.inFlight(), 0);
});

test('a chapter past a gap carries the nearest earlier context, and a new revision makes context stale', async () => {
  const { novel, service, calls, built, translate } = setup([
    { characters: [hero, elder], location: 'Sky City' },
    { characters: [elder], location: 'Far Valley' },
    { characters: [hero], location: 'Sky City' }
  ]);
  await built(1);
  const third = await built(3);
  assert.equal(third.priorChapterNumber, 1);
  assert.deepEqual(calls[1].previous, { characters: [hero, elder], location: 'Sky City' });

  translate(1, 'Ye Wuque met Elder Mo, retold.');
  assert.deepEqual(service.getContext({ novelId: novel.id, chapterNumber: 1 }), { status: 'none' });
  await built(1);
  // Memory already runs to chapter 3, so rebuilding chapter 1 must not see what chapter 3 knew.
  assert.equal(calls[2].previous, null);
});

test('a failed build says why and can be tried again; a chapter without English is refused', async () => {
  const { novel, service, built, database } = setup([new Error('Ollama novel context timed out'), { characters: [], location: '' }]);
  assert.deepEqual(await built(1), { status: 'failed', error: 'Ollama novel context timed out' });
  assert.equal((await built(1)).status, 'ready');

  database.prepare('delete from translation_revisions where chapter_id = (select id from chapters where chapter_number = 2)').run();
  assert.throws(() => service.startContext({ novelId: novel.id, chapterNumber: 2 }), ConflictError);
});

test('context fields left in Chinese are dropped, and the prompt carries the prior facts', () => {
  const context = { characters: [{ ...hero, sectAffiliation: '天宗' }, { ...elder, name: '莫长老' }], location: '天城' };
  const translated = applyContextTranslations(context, [{ id: 'character-0-sectAffiliation', translation: '天宗' }, { id: 'location', translation: 'Sky City' }]);
  assert.deepEqual(translated, { characters: [{ ...hero, sectAffiliation: '' }], location: 'Sky City' });
  assert.deepEqual(mergeCharacterMemory([elder], [{ ...elder, name: 'elder mo', cultivationLevel: '' }]), [{ ...elder, name: 'elder mo' }]);

  const chapter = { paragraphs: [{ source: '', translation: 'During the night, Elder Mo (the elder) left.' }] };
  assert.deepEqual(charactersInChapter([{ name: 'Du' }, { name: 'Elder Mo (the elder)' }, { name: 'Mo' }], chapter).map((c) => c.name), ['Elder Mo (the elder)', 'Mo']);

  const prompt = buildNovelContextPrompt({ title: 'Chapter 2', paragraphs: [{ source: '走', translation: 'Go' }] }, { characters: [hero], location: 'Sky City' });
  assert.match(prompt, /Chapter title: Chapter 2/);
  assert.match(prompt, /"location":"Sky City"/);
  assert.match(prompt, /\[\{"source":"走","translation":"Go"\}\]/);
});

test('a build waits until no translation is running, and only the chapter last asked for is built', async () => {
  let idle = false;
  const { novel, service, calls } = setup([{ characters: [hero], location: 'Sky City' }], { isIdle: () => idle });
  const at = (chapterNumber) => service.getContext({ novelId: novel.id, chapterNumber }).status;
  service.startContext({ novelId: novel.id, chapterNumber: 1 });
  service.startContext({ novelId: novel.id, chapterNumber: 2 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([at(1), at(2), calls.length, service.inFlight()], ['none', 'waiting', 0, 1], 'chapter 1 was passed over for chapter 2');

  idle = true;
  while (at(2) !== 'ready') await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((call) => call.chapter.title), ['Chapter 2']);
  assert.equal(service.inFlight(), 0);
});
