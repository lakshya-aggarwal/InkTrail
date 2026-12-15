import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { createServedTextService } from '../../src/corrections/served-text.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { ConflictError, ValidationError } from '../../src/domain/errors.js';
import { actualChapterText, cleanFeedbackSource, createFeedbackVerificationService } from '../../src/feedback/feedback-verification-service.js';
import { createMemoryRepository } from '../../src/memory/memory-repository.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { readTranslationProfile } from '../../src/translation/chunking.js';
import { buildFeedbackPrompt, feedbackContext } from '../../src/translation/ollama-translation-provider.js';

function setup(answer) {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-12-15T00:00:00.000Z');
  const repositories = {
    chapters: createChapterRepository(database, clock),
    memory: createMemoryRepository(database, clock),
    served: createServedTextService(database)
  };
  const novel = createNovelRepository(database, clock).createNovel({ title: 'Feedback' });
  const chapter = repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber: 1, title: '第一章', originalText: '林雪看着师弟。\n\n他笑了。\n\n“走吧。”', sourceUrl: null });
  repositories.chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'Lin Xue looked at her younger brother.\n\nHe smiled.\n\n“Let’s go.”', provider: 'p', model: 'm', translatedTitle: 'Chapter 1', meta: {} });
  const calls = [];
  const provider = { async verifyFeedback(served, request) { calls.push({ served, request }); return answer; } };
  const service = createFeedbackVerificationService({ database, repositories, provider, clock });
  const read = () => repositories.served.serve({ novelId: novel.id, chapterId: chapter.id, originalText: chapter.originalText }).paragraphs;
  return { database, novel, repositories, service, calls, read };
}

const accepted = {
  accepted: true,
  summary: '师弟 is a sect junior brother.',
  corrections: [
    { source: '林雪看着师弟。', from: 'her younger brother', to: 'her junior brother', reason: 'sect rank' },
    { source: '走', from: '"Let\'s go."', to: '"Come on."', reason: 'tone' },
    { source: '师弟', from: 'not in the chapter', to: 'anything', reason: 'none' }
  ],
  terms: [
    { source: '林雪', translation: 'Lin Xue', type: 'name', note: '', gender: 'female' },
    { source: '师弟', translation: 'junior brother', type: 'title', note: 'sect rank', gender: '' }
  ]
};

test('accepted feedback remembers its corrections, terms and gender, and the chapter reads corrected', async () => {
  const { novel, repositories, service, calls, read, database } = setup(accepted);
  const result = await service.checkFeedback({ novelId: novel.id, chapterNumber: '1', feedback: '  师弟 is a sect rank.  ', paragraphs: [1, 1, 3, 99, 'x'] });

  assert.deepEqual(calls[0].request, { feedback: '师弟 is a sect rank.', picked: [1, 3] });
  assert.equal(calls[0].served.title, 'Chapter 1');
  assert.deepEqual(calls[0].served.paragraphs[0], { source: '林雪看着师弟。', translation: 'Lin Xue looked at her younger brother.' });
  assert.equal(result.ignoredCorrections, 1);
  // The model wrote straight quotes; the stored rule keeps the chapter's curly ones so it matches.
  assert.equal(result.corrections[1].from, '“Let’s go.”');
  assert.equal(result.saved, 5, 'two corrections, one gender list and two memory entries');
  assert.deepEqual(read(), ['Lin Xue looked at her junior brother.', 'He smiled.', '"Come on."']);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id).map((entry) => [entry.sourceTerm, entry.preferredRendering, entry.semanticScope]), [['师弟', 'junior brother', 'title'], ['林雪', 'Lin Xue', 'name']]);
  assert.deepEqual(readTranslationProfile(database, novel.id).femaleTerms, ['林雪']);

  const again = await service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: 'Same again.' });
  assert.equal(again.saved, 0, 'nothing is stored twice');
});

test('gender feedback on a known name changes the gender lists, not the name', async () => {
  const { novel, repositories, service, database } = setup({ ...accepted, corrections: [], terms: [{ source: '林雪', translation: 'Lin Snow', type: 'name', note: '', gender: 'male' }] });
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '林雪', preferredRendering: 'Lin Xue', semanticScope: 'name', evidence: 'test', confidence: 1 });
  database.prepare(`update novels set translation_profile_json = json_set(translation_profile_json, '$.femaleTerms', json('["林雪"]')) where id = ?`).run(novel.id);

  assert.equal((await service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: '林雪 is a man.' })).saved, 1);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id).map((entry) => entry.preferredRendering), ['Lin Xue']);
  const profile = readTranslationProfile(database, novel.id);
  assert.deepEqual([profile.femaleTerms, profile.maleTerms], [[], ['林雪']]);
});

test('rejected feedback stores nothing, and bad requests are refused before the model is asked', async () => {
  const { novel, repositories, service, calls, read } = setup({ ...accepted, accepted: false, summary: 'The source says brother.' });
  const result = await service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: 'Wrong.' });
  assert.equal(result.accepted, false);
  assert.equal(result.saved, 0);
  assert.equal(read()[0], 'Lin Xue looked at her younger brother.');
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id), []);

  await assert.rejects(service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: '  ' }), ValidationError);
  await assert.rejects(service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: 'x'.repeat(2_001) }), ValidationError);
  await assert.rejects(service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: 'ok', paragraphs: 3 }), ValidationError);
  const untranslated = repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber: 2, title: '第二章', originalText: '文', sourceUrl: null });
  assert.ok(untranslated);
  await assert.rejects(service.checkFeedback({ novelId: novel.id, chapterNumber: 2, feedback: 'ok' }), ConflictError);
  assert.equal(calls.length, 1);
});

test('feedback sources are one Chinese term, sect ranks are kept from sentences, and quotes match either way', () => {
  assert.equal(cleanFeedbackSource('林雪'), '林雪');
  assert.equal(cleanFeedbackSource('他是我的师兄，不是哥哥'), '师兄');
  assert.equal(cleanFeedbackSource('他是我的哥哥，不是别人的'), null);
  assert.equal(cleanFeedbackSource('Lin Xue'), null);
  assert.equal(cleanFeedbackSource(''), null);
  const paragraphs = [{ source: '“走吧。”', translation: '“Let’s go.”' }];
  assert.equal(actualChapterText(paragraphs, { source: '走', from: '"Let\'s go."' }), '“Let’s go.”');
  assert.equal(actualChapterText(paragraphs, { source: '来', from: '"Let\'s go."' }), null);
});

test('the feedback prompt sends picked paragraphs with their neighbours, or paragraphs that share a word', () => {
  const chapter = { title: 'Chapter 9', paragraphs: Array.from({ length: 20 }, (_, index) => ({ source: `源${index + 1}`, translation: index === 15 ? 'The brother smiled.' : `Line ${index + 1}.` })) };
  assert.equal(feedbackContext(chapter, 'anything', [5]), '4. Chinese: 源4\nEnglish: Line 4.\n\n5. Chinese: 源5\nEnglish: Line 5.\n\n6. Chinese: 源6\nEnglish: Line 6.');
  assert.equal(feedbackContext(chapter, 'the brother is a junior', []), '16. Chinese: 源16\nEnglish: The brother smiled.');
  assert.equal(feedbackContext(chapter, 'no match', []).split('\n\n').length, 14);
  const prompt = buildFeedbackPrompt(chapter, 'It is wrong.', [5]);
  assert.match(prompt, /The reader pointed at paragraphs 5\./);
  assert.match(prompt, /Feedback: It is wrong\.\n\nChapter: Chapter 9\n\n4\. Chinese/);
});

test('a running check counts as model work, so background name learning waits for it', async () => {
  const { novel, repositories, service, database } = setup(accepted);
  let during = null;
  const slow = createFeedbackVerificationService({
    database,
    repositories,
    provider: { async verifyFeedback() { during = slow.inFlight(); throw new Error('model down'); } }
  });
  await assert.rejects(slow.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: 'Check.' }), /model down/);
  assert.equal(during, 1);
  assert.equal(slow.inFlight(), 0);
  assert.equal(service.inFlight(), 0);
});

test('changing an imported legacy glossary term keeps it in the glossary, so serving still uses it', async () => {
  const { novel, repositories, service, database } = setup({ accepted: true, summary: 'Use divine power.', corrections: [], terms: [{ source: '师弟', translation: 'junior fellow', type: 'title', note: 'reader asked', gender: '' }] });
  database.prepare(`insert into memory_entries (id, novel_id, source_term, preferred_rendering, semantic_scope, evidence, confidence, created_at, updated_at)
    values ('g1', ?, '师弟', 'junior brother', 'title', '{"origin":"legacy-glossary","position":3,"type":"title","gender":null,"note":null}', 1, 'then', 'then')`).run(novel.id);

  await service.checkFeedback({ novelId: novel.id, chapterNumber: 1, feedback: 'Use junior fellow.' });
  const [entry] = repositories.memory.listVerifiedMemoryEntries(novel.id);
  assert.equal(entry.preferredRendering, 'junior fellow');
  assert.deepEqual(JSON.parse(entry.evidence), { origin: 'legacy-glossary', position: 3, type: 'title', gender: null, note: 'reader feedback: reader asked' });
});
