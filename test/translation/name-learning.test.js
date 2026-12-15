import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { NotFoundError, TranslationProviderError, ValidationError } from '../../src/domain/errors.js';
import { createLearnedNameRepository } from '../../src/memory/learned-name-repository.js';
import { createMemoryRepository } from '../../src/memory/memory-repository.js';
import { acceptLearnedNames, correctableRendering, createNameLearningService } from '../../src/memory/name-learning-service.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { createSourceRepository } from '../../src/sources/source-repository.js';
import { createQualityFindingRepository } from '../../src/translation/quality-finding-repository.js';
import { createTranslationService } from '../../src/translation/translation-service.js';
import { buildNameLearningPrompt } from '../../src/translation/ollama-translation-provider.js';

function fixture(learnNames) {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-12-15T00:00:00.000Z');
  const repositories = {
    novels: createNovelRepository(database, clock),
    chapters: createChapterRepository(database, clock),
    sources: createSourceRepository(database, clock),
    findings: createQualityFindingRepository(database, clock),
    memory: createMemoryRepository(database, clock),
    learnedNames: createLearnedNameRepository(database, clock)
  };
  const calls = [];
  const provider = {
    provider: 'fake',
    model: 'fake-model',
    async translate({ originalChinese }) {
      return { paragraphs: originalChinese.split(/\n\s*\n/).map((segment) => segment.replace('林雪', 'Lin Xue').replace('叶无缺', 'Ye Wuque').replace(/[㐀-鿿。]/g, '') || 'Text.') };
    },
    ...(learnNames ? { async learnNames(pairs, options) { calls.push({ pairs, options }); return learnNames(pairs); } } : {})
  };
  const translation = createTranslationService({ database, repositories, provider });
  const learning = createNameLearningService({ database, repositories, provider });
  const novel = repositories.novels.createNovel({ title: 'Names' });
  const source = repositories.sources.createOrGetNovelSource({ novelId: novel.id, site: 'fixture', externalNovelId: novel.id, sourceUrl: `https://fixture.test/${novel.id}`, normalizedUrl: `https://fixture.test/${novel.id}`, title: novel.title });
  const addChapter = async (chapterNumber, originalText) => {
    const chapter = repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber, title: `Chapter ${chapterNumber}`, originalText });
    repositories.sources.createChapterSource({
      novelId: novel.id, chapterId: chapter.id, novelSourceId: source.id, site: 'fixture', externalChapterId: `${novel.id}-${chapterNumber}`,
      sourceUrl: `https://fixture.test/${novel.id}/${chapterNumber}`, normalizedUrl: `https://fixture.test/${novel.id}/${chapterNumber}`, sourceTitle: chapter.title,
      previousSourceUrl: null, nextSourceUrl: null, fetchedAt: '2026-12-15T00:00:00.000Z', contentSha256: `${novel.id}-${chapterNumber}`
    });
    await translation.translateChapter({ novelId: novel.id, chapterNumber });
    return chapter;
  };
  const drain = async () => { while (await learning.learnNext()); };
  return { database, repositories, learning, novel, addChapter, drain, calls };
}

const LIN_XUE = { chinese: '林雪', english: 'Lin Xue', suggested: 'Lin Xue', type: 'name', gender: 'female' };

test('keeps only real, new names from the model answer, as the legacy reader did', () => {
  const accepted = acceptLearnedNames([
    LIN_XUE,
    { ...LIN_XUE, suggested: 'Lin Snow' },
    { chinese: '叶无缺', english: 'Ye Wu Que', suggested: 'YE WUQUE', type: 'person', gender: 'unknown' },
    { chinese: '雪', english: '', suggested: 'Snow', type: 'name', gender: '' },
    { chinese: '萧炎', english: '', suggested: 'Xiao Yan', type: 'name', gender: 'male' },
    { chinese: '天剑宗', english: '', suggested: '天剑 Sect', type: 'sect', gender: '' },
    { chinese: '师兄', english: '', suggested: 'Senior Brother', type: 'title', gender: '' }
  ], { chinese: '林雪看着叶无缺。天剑宗。师兄。', english: 'Lin Xue looked at Ye Wuque.', known: new Set(['师兄']) });

  assert.deepEqual(accepted, [
    { sourceTerm: '林雪', suggested: 'Lin Xue', used: 'Lin Xue', type: 'name', gender: 'female' },
    // A shouted suggestion is title-cased, a rendering the translation never used is blanked, an unknown type is a term.
    { sourceTerm: '叶无缺', suggested: 'Ye Wuque', used: '', type: 'term', gender: '' }
  ]);
});

test('the learning prompt lists the known terms to skip', () => {
  const prompt = buildNameLearningPrompt([{ chinese: '林雪笑了。', english: 'Lin Xue smiled.' }], ['师兄', '天剑宗']);
  assert.match(prompt, /Known \(skip these\): 师兄、天剑宗/);
  assert.match(prompt, /"chinese":"林雪笑了。"/);
});

test('names seen in new chapters are listed with their evidence, and approving the consistent ones adds memory and gender', async (t) => {
  const { database, repositories, learning, novel, addChapter, drain, calls } = fixture((pairs) => {
    const chinese = pairs.map((pair) => pair.chinese).join('');
    return [
      ...(chinese.includes('林雪') ? [LIN_XUE] : []),
      ...(chinese.includes('天剑宗') ? [{ chinese: '天剑宗', english: '', suggested: 'Heavenly Sword Sect', type: 'sect', gender: '' }] : [])
    ];
  });
  t.after(() => database.close());
  await addChapter(1, '林雪来了。\n\n天剑宗。');
  await addChapter(2, '林雪笑了。');
  assert.deepEqual(learning.list(novel.id).items, []);
  assert.equal(learning.list(novel.id).queued, 2);
  await drain();
  await addChapter(3, '林雪走了。');
  await drain();

  const { items, queued } = learning.list(novel.id);
  assert.equal(queued, 0);
  assert.deepEqual(items.map(({ sourceTerm, suggested, type, gender, chapterCount, consistent }) => [sourceTerm, suggested, type, gender, chapterCount, consistent]), [
    ['林雪', 'Lin Xue', 'name', 'female', 3, true],
    ['天剑宗', 'Heavenly Sword Sect', 'sect', '', 1, false]
  ]);
  assert.deepEqual(items[0].usedRenderings, [{ text: 'Lin Xue', count: 3 }]);
  // The newest chapter is read first.
  assert.equal(calls[0].pairs[0].chinese, '林雪笑了。');

  const approved = learning.approveConsistent(novel.id);
  assert.equal(approved.approved, 1);
  assert.deepEqual(approved.items.map((item) => item.sourceTerm), ['天剑宗']);
  const memory = repositories.memory.listVerifiedMemoryEntries(novel.id);
  assert.deepEqual(memory.map(({ sourceTerm, preferredRendering, semanticScope }) => [sourceTerm, preferredRendering, semanticScope]), [['林雪', 'Lin Xue', 'name']]);
  assert.deepEqual(JSON.parse(database.prepare('select translation_profile_json from novels where id = ?').get(novel.id).translation_profile_json).femaleTerms, ['林雪']);

  // A known name is no longer offered to the model, nor listed again when a later chapter has it.
  await addChapter(4, '林雪回来了。');
  await drain();
  assert.deepEqual(calls.at(-1).options.known, ['林雪']);
  assert.deepEqual(learning.list(novel.id).items.map((item) => item.sourceTerm), ['天剑宗']);
});

test('approving takes an edited rendering, rejecting hides a name for good, and both refuse what is not waiting', async (t) => {
  const { database, repositories, learning, novel, addChapter, drain } = fixture(() => [
    LIN_XUE,
    { chinese: '叶无缺', english: 'Ye Wuque', suggested: 'Ye Wuque', type: 'name', gender: 'male' }
  ]);
  t.after(() => database.close());
  await addChapter(1, '林雪看着叶无缺。');
  await drain();

  assert.throws(() => learning.approve(novel.id, { sourceTerm: '林雪', rendering: '林 Xue' }), ValidationError);
  assert.throws(() => learning.approve(novel.id, { sourceTerm: '萧炎', rendering: 'Xiao Yan' }), NotFoundError);
  learning.approve(novel.id, { sourceTerm: '林雪', rendering: ' Lin Shuang ' });
  learning.reject(novel.id, { sourceTerm: '叶无缺' });
  assert.throws(() => learning.reject(novel.id, { sourceTerm: '叶无缺' }), NotFoundError);

  assert.deepEqual(learning.list(novel.id).items, []);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id).map(({ preferredRendering }) => preferredRendering), ['Lin Shuang']);
  // One chapter is not enough to trust a gender.
  assert.equal(JSON.parse(database.prepare('select translation_profile_json from novels where id = ?').get(novel.id).translation_profile_json).femaleTerms, undefined);

  await addChapter(2, '叶无缺又来了。');
  await drain();
  assert.deepEqual(learning.list(novel.id).items, []);
});

test('learning stops before a model call when translation starts, and waits out Ollama being down', async (t) => {
  let fail = true;
  const { database, learning, novel, addChapter } = fixture(() => {
    if (fail) throw new TranslationProviderError('Ollama repair request failed');
    return [LIN_XUE];
  });
  t.after(() => database.close());
  await addChapter(1, '林雪来了。');

  assert.equal(await learning.learnNext({ shouldContinue: () => false }), true);
  assert.equal(learning.list(novel.id).queued, 1);
  await assert.rejects(() => learning.learnNext(), /request failed/);
  assert.equal(learning.list(novel.id).queued, 1);
  fail = false;
  assert.equal(await learning.learnNext(), true);
  assert.equal(await learning.learnNext(), false);
  assert.deepEqual(learning.list(novel.id).items.map((item) => item.sourceTerm), ['林雪']);
});

test('a provider without name learning leaves the queue alone', async (t) => {
  const { database, learning, novel, addChapter } = fixture(null);
  t.after(() => database.close());
  await addChapter(1, '林雪来了。');
  assert.equal(await learning.learnNext(), false);
  assert.equal(learning.list(novel.id).queued, 1);
});

const legacyRow = (database, novelId, { source, translation = '', suggested, type = 'name', gender = '', chapters, status = 'pending' }) => database.prepare(`
  insert into learned_names (novel_id, source, translation, type, gender, suggested, chapters_json, status, first_seen, last_seen)
  values (?, ?, ?, ?, ?, ?, ?, ?, '2026-11-02', '2026-11-02')
`).run(novelId, source, translation, type, gender, suggested, JSON.stringify(chapters), status);

test('names imported from the legacy reader are one list with new ones, and keep their decisions', async (t) => {
  const { database, learning, novel, addChapter, drain } = fixture(() => [
    { chinese: '林雪', english: 'Lin Xue', suggested: 'Lin Xue', type: 'name', gender: 'female' },
    { chinese: '叶无缺', english: '', suggested: 'Ye Wuque', type: 'name', gender: 'male' }
  ]);
  t.after(() => database.close());
  legacyRow(database, novel.id, { source: '林雪', translation: 'Lin Shue', suggested: 'Lin Xue', gender: 'female', chapters: ['Chapter 5207: Why??', 'Chapter 5208: Snow'] });
  legacyRow(database, novel.id, { source: '叶无缺', suggested: 'Ye Wuque', chapters: ['Chapter 12: Ye'], status: 'rejected' });
  legacyRow(database, novel.id, { source: '永夜天墓', translation: 'Eternal Night Tomb', suggested: 'Eternal Night Heavenly Tomb', type: 'place', chapters: ['Chapter 1: One'], status: 'approved' });

  // This chapter's English title carries the author's number 5207, so it is the chapter the legacy row already counted.
  const chapter = await addChapter(1, '林雪看着叶无缺。');
  database.prepare('update translation_revisions set translated_title = ? where chapter_id = ?').run('Chapter 5207: Why??', chapter.id);
  await drain();

  const [linXue, ...others] = learning.list(novel.id).items;
  assert.deepEqual(others, []);
  assert.equal(linXue.chapterCount, 2);
  assert.deepEqual(linXue.usedRenderings, [{ text: 'Lin Shue', count: 2 }, { text: 'Lin Xue', count: 1 }]);
  assert.equal(linXue.gender, 'female');
  // A rejected legacy name stays rejected when a new rendering of it is learned.
  assert.deepEqual(database.prepare("select translation, status from learned_names where source = '叶无缺' order by translation").all().map((row) => [row.translation, row.status]), [['', 'rejected']]);
});

test('approving a name corrects the other renderings in chapters already translated', async (t) => {
  const { database, repositories, learning, novel, addChapter } = fixture(null);
  t.after(() => database.close());
  const chapter = await addChapter(1, '林雪笑了。');
  repositories.chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'Lin Shue smiled at Brother Lin.', provider: 'fake', model: 'fake-model' });
  legacyRow(database, novel.id, { source: '林雪', translation: 'Lin Shue', suggested: 'Lin Xue', chapters: ['Chapter 1: Smile'] });
  legacyRow(database, novel.id, { source: '林雪', translation: 'Lin', suggested: 'Lin Xue', chapters: ['Chapter 2: Again'] });

  learning.approve(novel.id, { sourceTerm: '林雪', rendering: 'Lin Xue' });

  assert.deepEqual(database.prepare("select from_text, to_text, origin from corrections where source_term = '林雪'").all().map((row) => [row.from_text, row.to_text, row.origin]), [['Lin Shue', 'Lin Xue', 'learned']]);
  const served = repositories.served ?? (await import('../../src/corrections/served-text.js')).createServedTextService(database);
  assert.equal(served.serve({ novelId: novel.id, chapterId: chapter.id, originalText: '林雪笑了。' }).translatedText, 'Lin Xue smiled at Brother Lin.');
});

test('a rendering is corrected only when it cannot overlap the approved name', () => {
  assert.equal(correctableRendering('Lin Shue', 'Lin Xue'), true);
  assert.equal(correctableRendering('Xiaosa', 'Brother Xiaosa'), false);
  assert.equal(correctableRendering('Lin', 'Lin Xue'), false);
  assert.equal(correctableRendering('lin shue', 'Lin Xue'), false);
});

test('the list shows the fifty names seen most, and counts all of them', async (t) => {
  const { database, learning, novel } = fixture(null);
  t.after(() => database.close());
  for (let index = 0; index < 60; index += 1) {
    const source = `名${String.fromCodePoint(0x4e00 + index)}`;
    const suggested = `Ming ${'ABCDEFGHIJ'[index % 10]}${'abcdefghij'[Math.floor(index / 10)]}`;
    legacyRow(database, novel.id, { source, translation: suggested, suggested, chapters: Array.from({ length: (index % 4) + 1 }, (_, n) => `Chapter ${n + 1}: Title`) });
  }

  const listed = learning.list(novel.id);
  assert.equal(listed.items.length, 50);
  assert.equal(listed.total, 60);
  assert.equal(listed.items[0].chapterCount, 4);
  assert.equal(listed.consistentCount, 30);
  assert.equal(learning.approveConsistent(novel.id).approved, 30);
});

test('approving consistent names in bulk adds memory only, and skips names the translations wrote differently', async (t) => {
  const { database, repositories, learning, novel } = fixture(null);
  t.after(() => database.close());
  const chapters = ['Chapter 1: One', 'Chapter 2: Two', 'Chapter 3: Three'];
  legacyRow(database, novel.id, { source: '太叔柔', translation: 'Taishu Rou', suggested: 'Taishu Rou', gender: 'female', chapters });
  legacyRow(database, novel.id, { source: '太叔柔', translation: 'Tai Shu Rou', suggested: 'Taishu Rou', gender: 'female', chapters: ['Chapter 4: Four'] });
  // The translations call this one a True God; romanizing the title would undo them.
  legacyRow(database, novel.id, { source: '帛訞真神', translation: 'Boyao True God', suggested: 'Bo Yao Zhen Shen', chapters });

  const listed = learning.list(novel.id);
  assert.deepEqual(listed.items.map((item) => [item.sourceTerm, item.consistent]), [['太叔柔', true], ['帛訞真神', false]]);
  assert.equal(learning.approveConsistent(novel.id).approved, 1);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id).map((entry) => entry.preferredRendering), ['Taishu Rou']);
  assert.equal(database.prepare("select count(*) as count from corrections where origin = 'learned'").get().count, 0);
});

test('a part the model times out on is skipped, so it cannot hold the model on every idle moment', async (t) => {
  const { database, learning, novel, addChapter } = fixture(() => { throw new TranslationProviderError('Ollama repair timed out'); });
  t.after(() => database.close());
  await addChapter(1, '林雪来了。');

  assert.equal(await learning.learnNext(), true);
  assert.equal(learning.list(novel.id).queued, 0);
  assert.equal(await learning.learnNext(), false);
});
