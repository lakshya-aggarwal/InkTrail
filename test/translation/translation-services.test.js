import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { ConflictError, TranslationProviderError } from '../../src/domain/errors.js';
import { createFeedbackRepository } from '../../src/feedback/feedback-repository.js';
import { createFeedbackVerificationService } from '../../src/feedback/feedback-verification-service.js';
import { createJobRepository } from '../../src/jobs/job-repository.js';
import { createMemoryRepository } from '../../src/memory/memory-repository.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { createSourceRepository } from '../../src/sources/source-repository.js';
import { createQualityFindingRepository } from '../../src/translation/quality-finding-repository.js';
import { createTranslationService } from '../../src/translation/translation-service.js';

function fixture() {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-10-13T00:00:00.000Z');
  const repositories = {
    novels: createNovelRepository(database, clock),
    chapters: createChapterRepository(database, clock),
    sources: createSourceRepository(database, clock),
    findings: createQualityFindingRepository(database, clock),
    memory: createMemoryRepository(database, clock),
    jobs: createJobRepository(database, clock),
    feedback: createFeedbackRepository(database, clock)
  };
  return { database, repositories };
}

function sourceChapter(repositories, novel, chapter, externalChapterId) {
  const source = repositories.sources.createOrGetNovelSource({
    novelId: novel.id,
    site: 'fixture',
    externalNovelId: novel.id,
    sourceUrl: `https://fixture.test/novels/${novel.id}`,
    normalizedUrl: `https://fixture.test/novels/${novel.id}`,
    title: novel.title
  });
  repositories.sources.createChapterSource({
    novelId: novel.id,
    chapterId: chapter.id,
    novelSourceId: source.id,
    site: 'fixture',
    externalChapterId,
    sourceUrl: `https://fixture.test/chapters/${externalChapterId}`,
    normalizedUrl: `https://fixture.test/chapters/${externalChapterId}`,
    sourceTitle: chapter.title,
    previousSourceUrl: null,
    nextSourceUrl: null,
    fetchedAt: '2026-10-13T00:00:00.000Z',
    contentSha256: externalChapterId
  });
}

function seededChapter(repositories, novel, chapterNumber, originalText = '第一段。\n\n第二段。') {
  const chapter = repositories.chapters.recordChapter({
    novelId: novel.id,
    chapterNumber,
    title: `Chapter ${chapterNumber}`,
    originalText
  });
  sourceChapter(repositories, novel, chapter, `${novel.id}-${chapterNumber}`);
  return chapter;
}

function provider(paragraphs) {
  return {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      return { paragraphs, input };
    }
  };
}

function feedbackReport(repositories, novel, chapter, {
  translatedText = 'Original translation',
  selectedText = translatedText,
  proposedCorrection = 'Corrected translation'
} = {}) {
  const revision = repositories.chapters.addTranslationRevision({
    chapterId: chapter.id,
    translatedText,
    provider: 'fake',
    model: 'fake-model'
  });
  return repositories.feedback.submitFeedbackReport({
    novelId: novel.id,
    chapterId: chapter.id,
    translationRevisionId: revision.id,
    selectedText,
    sourceContext: '第一段。',
    translatedContext: translatedText,
    proposedCorrection,
    reason: 'Verified terminology'
  });
}

test('translates sourced chapters with the previous chapter ending, present memory terms with gender, and the chapter title', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const otherNovel = repositories.novels.createNovel({ title: 'Second' });
  database.prepare('update novels set translation_profile_json = ? where id = ?').run(JSON.stringify({ femaleTerms: ['林雪'] }), novel.id);
  seededChapter(repositories, novel, 3, '更早的一段。');
  const previous = seededChapter(repositories, novel, 4, '一。\n\n二。\n\n三。\n\n四。');
  repositories.chapters.addTranslationRevision({ chapterId: previous.id, translatedText: 'One.\n\nTwo.\n\nLin Shue left.\n\nFour.', provider: 'fake', model: 'fake-model' });
  // A reader's correction reaches the next chapter's story context, so a fixed name is not carried forward misspelled.
  database.prepare("insert into corrections (id, novel_id, from_text, to_text, origin, created_at) values ('c1', ?, 'Lin Shue', 'Lin Xue', 'manual', '2026-10-13')").run(novel.id);
  const chapter = repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber: 5, title: '第五章 归来', originalText: '师兄看着林雪。\n\n第二段。' });
  sourceChapter(repositories, novel, chapter, `${novel.id}-5`);
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'ranks', evidence: 'verified', confidence: 1 });
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '林雪', preferredRendering: 'Lin Xue', semanticScope: 'name', evidence: 'verified', confidence: 1 });
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '天剑宗', preferredRendering: 'Heavenly Sword Sect', semanticScope: 'sect', evidence: 'verified', confidence: 1 });
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '归来', preferredRendering: 'Return', semanticScope: 'term', evidence: 'only in the title', confidence: 1 });
  repositories.memory.saveVerifiedMemoryEntry({ novelId: otherNovel.id, sourceTerm: '师兄', preferredRendering: 'elder brother', semanticScope: 'ranks', evidence: 'other novel', confidence: 1 });
  let request;
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      request = input;
      return { paragraphs: ['First paragraph.', 'Second paragraph.'], title: 'Chapter 5: Return' };
    }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 5 });

  assert.equal(result.revision.revision, 1);
  assert.equal(result.revision.translatedText, 'First paragraph.\n\nSecond paragraph.');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(request.storyContext, ['Two.', 'Lin Xue left.', 'Four.']);
  assert.equal(request.priorContext, undefined);
  assert.equal(request.chapterTitle, '第五章 归来');
  const sent = request.verifiedMemory.map(({ preferredRendering, gender = null }) => [preferredRendering, gender]).sort();
  assert.deepEqual(sent, [['Lin Xue', 'female'], ['Return', null], ['senior brother', null]]);
  assert.equal(repositories.chapters.getLatestRevisionDetail(chapter.id).translatedTitle, 'Chapter 5: Return');
});

test('sends no story context when the previous chapter has no English, and keeps a Chinese title out of the revision', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'No English yet' });
  seededChapter(repositories, novel, 1, '前一章。');
  const chapter = repositories.chapters.recordChapter({ novelId: novel.id, chapterNumber: 2, title: '第二章 夜', originalText: '第一段。' });
  sourceChapter(repositories, novel, chapter, `${novel.id}-2`);
  let request;
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      request = input;
      return { paragraphs: ['First paragraph.'], title: '第二章 Night' };
    }
  } });

  await translate.translateChapter({ novelId: novel.id, chapterNumber: 2 });

  assert.equal(request.storyContext, undefined);
  assert.equal(repositories.chapters.getLatestRevisionDetail(chapter.id).translatedTitle, null);
});

test('records the model captured by a durable translation request', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Model capture' });
  const chapter = seededChapter(repositories, novel, 1);
  const translate = createTranslationService({
    database,
    repositories,
    provider: {
      provider: 'ollama',
      model: 'qwen3:30b',
      async translate({ model }) {
        return { paragraphs: ['Model-specific translation.'], model };
      }
    }
  });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1, model: 'qwen3:8b' });

  assert.equal(result.revision.model, 'qwen3:8b');
  assert.equal(repositories.chapters.listTranslationRevisions(chapter.id).at(-1).model, 'qwen3:8b');
});

test('skips a claim-bound translation when a direct translation already completed its checkpoint', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Claim checkpoint' });
  const chapter = seededChapter(repositories, novel, 1);
  const job = repositories.jobs.createTranslationJob({ novelId: novel.id, target: { chapterNumbers: [1] }, priority: 0 });
  const claim = repositories.jobs.claimNextRunnable({ claimToken: 'claim-token', type: 'translate_chapters' });
  repositories.jobs.prepareTranslationAttempt({ novelId: novel.id, jobId: job.id, claimToken: claim.claimToken });
  const translate = createTranslationService({
    database,
    repositories,
    provider: provider(['Translation.']),
    qualityChecker: () => [{ kind: 'forced_check', details: 'Forced quality check.' }]
  });

  const direct = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });
  const skipped = await translate.translateChapter({
    novelId: novel.id,
    chapterNumber: 1,
    claim: { jobId: job.id, claimToken: claim.claimToken }
  });
  const anotherDirect = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(skipped.status, 'checkpoint_complete');
  assert.deepEqual(skipped.revision, direct.revision);
  assert.deepEqual(skipped.findings, []);
  assert.deepEqual(
    repositories.chapters.listTranslationRevisions(chapter.id).map(({ revision }) => revision),
    [1, 2]
  );
  assert.equal(anotherDirect.revision.revision, 2);
  assert.equal(database.prepare('select count(*) as count from translation_quality_findings').get().count, 2);
});

test('a reading translation keeps English that a job wrote while it was being made', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Reader and job' });
  const chapter = seededChapter(repositories, novel, 1);
  let jobWrites = null;
  const slow = provider(['Reader translation.']);
  const translate = createTranslationService({
    database,
    repositories,
    provider: { ...slow, async translate(input) { await jobWrites?.(); return slow.translate(input); } }
  });
  // While the reader's request is with the model, a job finishes the same chapter first.
  jobWrites = () => { jobWrites = null; repositories.chapters.addTranslationRevision({ chapterId: chapter.id, translatedText: 'Job translation.', provider: 'fake', model: 'fake' }); };

  const reading = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1, onlyIfUntranslated: true });

  assert.equal(reading.status, 'checkpoint_complete');
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['Job translation.']);
});

test('preserves a provider error without persisting a partial revision', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const chapter = seededChapter(repositories, novel, 1);
  const failure = new TranslationProviderError('provider unavailable');
  const translate = createTranslationService({
    database,
    repositories,
    provider: { provider: 'fake', model: 'fake-model', async translate() { throw failure; } }
  });

  await assert.rejects(() => translate.translateChapter({ novelId: novel.id, chapterNumber: 1 }), (error) => error === failure);
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id), []);
  assert.equal(database.prepare('select count(*) as count from translation_quality_findings').get().count, 0);
});

test('persists quality findings with the translation revision', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  seededChapter(repositories, novel, 1);
  const translate = createTranslationService({ database, repositories, provider: provider(['Leaked 中文.', 'Repeated prose.', 'Repeated prose.']) });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.deepEqual(result.findings.map(({ kind }) => kind).sort(), ['chinese_leakage', 'malformed_paragraph', 'repeated_prose']);
  assert.deepEqual(
    repositories.findings.listQualityFindings({ novelId: novel.id, translationRevisionId: result.revision.id }).map(({ kind }) => kind).sort(),
    ['chinese_leakage', 'malformed_paragraph', 'repeated_prose']
  );
});

test('rejects feedback without changing translation history or memory', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const chapter = seededChapter(repositories, novel, 1);
  const report = feedbackReport(repositories, novel, chapter);
  const verify = createFeedbackVerificationService({ database, repositories });

  const result = verify.verifyFeedback({ novelId: novel.id, reportId: report.id, status: 'rejected' });

  assert.equal(result.report.status, 'rejected');
  assert.equal(result.revision, null);
  assert.equal(result.memory, null);
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['Original translation']);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id), []);
});

test('marks feedback for review without changing translation history or memory', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const chapter = seededChapter(repositories, novel, 1);
  const report = feedbackReport(repositories, novel, chapter);
  const verify = createFeedbackVerificationService({ database, repositories });

  const result = verify.verifyFeedback({ novelId: novel.id, reportId: report.id, status: 'needs_review' });

  assert.equal(result.report.status, 'needs_review');
  assert.equal(result.revision, null);
  assert.equal(result.memory, null);
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['Original translation']);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id), []);
});

test('approval accepts full-chapter feedback and updates only the feedback novel memory', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const otherNovel = repositories.novels.createNovel({ title: 'Second' });
  const chapter = seededChapter(repositories, novel, 1);
  const report = feedbackReport(repositories, novel, chapter);
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '师兄', preferredRendering: 'old rendering', semanticScope: 'ranks', evidence: 'old', confidence: 0.5 });
  repositories.memory.saveVerifiedMemoryEntry({ novelId: otherNovel.id, sourceTerm: '师兄', preferredRendering: 'other rendering', semanticScope: 'ranks', evidence: 'other', confidence: 1 });
  const verify = createFeedbackVerificationService({ database, repositories });

  const result = verify.verifyFeedback({
    novelId: novel.id,
    reportId: report.id,
    status: 'approved',
    memory: { sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'ranks', evidence: 'feedback report', confidence: 1 }
  });

  assert.equal(result.report.status, 'approved');
  assert.equal(result.revision.translatedText, 'Corrected translation');
  assert.equal(result.revision.revision, 2);
  assert.equal(result.memory.preferredRendering, 'senior brother');
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['Original translation', 'Corrected translation']);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(otherNovel.id).map(({ preferredRendering }) => preferredRendering), ['other rendering']);
});

test('approval replaces a selected passage while preserving surrounding translated paragraphs', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const chapter = seededChapter(repositories, novel, 1);
  const report = feedbackReport(repositories, novel, chapter, {
    translatedText: 'Opening paragraph.\n\nSelected paragraph.\n\nClosing paragraph.',
    selectedText: 'Selected paragraph.',
    proposedCorrection: 'Corrected paragraph.'
  });
  const verify = createFeedbackVerificationService({ database, repositories });

  const result = verify.verifyFeedback({
    novelId: novel.id,
    reportId: report.id,
    status: 'approved',
    memory: { sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'ranks', evidence: 'feedback report', confidence: 1 }
  });

  assert.equal(result.revision.translatedText, 'Opening paragraph.\n\nCorrected paragraph.\n\nClosing paragraph.');
  assert.equal(repositories.chapters.getReaderChapter(novel.id, 1).translatedText, result.revision.translatedText);
  assert.deepEqual(
    repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText),
    ['Opening paragraph.\n\nSelected paragraph.\n\nClosing paragraph.', 'Opening paragraph.\n\nCorrected paragraph.\n\nClosing paragraph.']
  );
});

test('approval rejects feedback without a unique selected passage', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const missingChapter = seededChapter(repositories, novel, 1);
  const ambiguousChapter = seededChapter(repositories, novel, 2);
  const overlappingChapter = seededChapter(repositories, novel, 3);
  const missingReport = feedbackReport(repositories, novel, missingChapter, {
    translatedText: 'Opening paragraph.\n\nClosing paragraph.',
    selectedText: 'Absent paragraph.'
  });
  const ambiguousReport = feedbackReport(repositories, novel, ambiguousChapter, {
    translatedText: 'Repeated paragraph.\n\nRepeated paragraph.',
    selectedText: 'Repeated paragraph.',
    proposedCorrection: 'Corrected paragraph.'
  });
  const overlappingReport = feedbackReport(repositories, novel, overlappingChapter, {
    translatedText: 'banana',
    selectedText: 'ana',
    proposedCorrection: 'x'
  });
  const verify = createFeedbackVerificationService({ database, repositories });
  const memory = { sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'ranks', evidence: 'feedback report', confidence: 1 };

  assert.throws(() => verify.verifyFeedback({ novelId: novel.id, reportId: missingReport.id, status: 'approved', memory }), /does not match/);
  assert.throws(() => verify.verifyFeedback({ novelId: novel.id, reportId: ambiguousReport.id, status: 'approved', memory }), /ambiguous/);
  assert.throws(() => verify.verifyFeedback({ novelId: novel.id, reportId: overlappingReport.id, status: 'approved', memory }), /ambiguous/);
  assert.equal(repositories.feedback.listFeedbackReports({ novelId: novel.id, chapterId: missingChapter.id })[0].status, 'pending');
  assert.equal(repositories.feedback.listFeedbackReports({ novelId: novel.id, chapterId: ambiguousChapter.id })[0].status, 'pending');
  assert.equal(repositories.feedback.listFeedbackReports({ novelId: novel.id, chapterId: overlappingChapter.id })[0].status, 'pending');
  assert.deepEqual(repositories.chapters.listTranslationRevisions(missingChapter.id).map(({ translatedText }) => translatedText), ['Opening paragraph.\n\nClosing paragraph.']);
  assert.deepEqual(repositories.chapters.listTranslationRevisions(ambiguousChapter.id).map(({ translatedText }) => translatedText), ['Repeated paragraph.\n\nRepeated paragraph.']);
  assert.deepEqual(repositories.chapters.listTranslationRevisions(overlappingChapter.id).map(({ translatedText }) => translatedText), ['banana']);
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id), []);
});

test('rejects approval for feedback targeting a stale translation revision', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const chapter = seededChapter(repositories, novel, 1);
  const report = feedbackReport(repositories, novel, chapter);
  repositories.chapters.addTranslationRevision({
    chapterId: chapter.id,
    translatedText: 'Current translation',
    provider: 'fake',
    model: 'fake-model'
  });
  const verify = createFeedbackVerificationService({ database, repositories });

  assert.throws(
    () => verify.verifyFeedback({
      novelId: novel.id,
      reportId: report.id,
      status: 'approved',
      memory: { sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'ranks', evidence: 'feedback report', confidence: 1 }
    }),
    ConflictError
  );
  assert.equal(repositories.feedback.listFeedbackReports({ novelId: novel.id, chapterId: chapter.id })[0].status, 'pending');
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['Original translation', 'Current translation']);
  assert.equal(repositories.chapters.getReaderChapter(novel.id, 1).translatedText, 'Current translation');
  assert.deepEqual(repositories.memory.listVerifiedMemoryEntries(novel.id), []);
});

test('approval rolls back when verified memory cannot be stored', (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'First' });
  const chapter = seededChapter(repositories, novel, 1);
  const report = feedbackReport(repositories, novel, chapter);
  const verify = createFeedbackVerificationService({ database, repositories });

  assert.throws(
    () => verify.verifyFeedback({ novelId: novel.id, reportId: report.id, status: 'approved', memory: { sourceTerm: '' } }),
    /sourceTerm is required/
  );
  assert.equal(repositories.feedback.listFeedbackReports({ novelId: novel.id, chapterId: chapter.id })[0].status, 'pending');
  assert.deepEqual(repositories.chapters.listTranslationRevisions(chapter.id).map(({ translatedText }) => translatedText), ['Original translation']);
});

test('long chapters translate in balanced chunks that carry English context and only the glossary terms present', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Long' });
  database.prepare('update novels set translation_profile_json = ? where id = ?').run(JSON.stringify({ filterGlossary: true, styleNotes: 'Keep realms exact.' }), novel.id);
  const segments = Array.from({ length: 41 }, (_, index) => (index === 0 ? '师兄来了。' : `段落${index}。`));
  const chapter = seededChapter(repositories, novel, 1, segments.join('\n\n'));
  repositories.memory.saveVerifiedMemoryEntry({ novelId: novel.id, sourceTerm: '师兄', preferredRendering: 'senior brother', semanticScope: 'ranks', evidence: 'verified', confidence: 1 });
  const calls = [];
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      calls.push(input);
      return { paragraphs: input.originalChinese.split('\n\n').map((_, index) => `E${calls.length}-${index}`) };
    }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.deepEqual(calls.map((call) => call.originalChinese.split('\n\n').length), [21, 20]);
  assert.equal(calls[0].verifiedMemory.length, 1);
  assert.equal(calls[1].verifiedMemory.length, 0);
  assert.equal(calls[0].storyContext, undefined);
  assert.deepEqual(calls[1].storyContext, ['E1-18', 'E1-19', 'E1-20']);
  assert.equal(calls[1].styleNotes, 'Keep realms exact.');
  assert.equal(result.revision.translatedText.split('\n\n').length, 41);
  assert.equal(chapter.id, result.revision.chapterId);
});

test('Chinese the model leaves behind is repaired before quality findings are recorded', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Repair' });
  seededChapter(repositories, novel, 1, '他们到达玄天宗。\n\n第二段。');
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate() { return { paragraphs: ['They reached 玄天宗 at dawn after a long march.', 'Second paragraph.'] }; },
    async translateFragmentTerms() { return new Map([['玄天宗', 'Xuantian Sect']]); },
    async rewriteParagraphs() { return new Map(); }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(result.revision.translatedText, 'They reached Xuantian Sect at dawn after a long march.\n\nSecond paragraph.');
  assert.deepEqual(result.findings, []);
});

test('a translation records its prompt version, and is current only for the same model and prompt', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Versioned' });
  seededChapter(repositories, novel, 1);
  const translate = createTranslationService({ database, repositories, provider: provider(['One.', 'Two.']) });
  assert.equal(translate.translationIsCurrent({ novelId: novel.id, chapterNumber: 1 }), false);

  await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(translate.translationIsCurrent({ novelId: novel.id, chapterNumber: 1 }), true);
  assert.equal(translate.translationIsCurrent({ novelId: novel.id, chapterNumber: 1, model: 'other-model' }), false);
  database.prepare('update novels set translation_profile_json = ? where id = ?').run(JSON.stringify({ styleNotes: 'New rule.' }), novel.id);
  assert.equal(translate.translationIsCurrent({ novelId: novel.id, chapterNumber: 1 }), false);
});

test('a chunk whose English drifted out of line is retranslated in halves', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Shifted' });
  const segments = Array.from({ length: 20 }, (_, index) => `${'字'.repeat(10 + ((index * 7) % 17) * 4)}${index}`);
  seededChapter(repositories, novel, 1, segments.join('\n\n'));
  const english = (chinese) => chinese.split('\n\n').map((text) => text.replace(/字/g, 'ab '));
  let calls = 0;
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      calls += 1;
      const lines = english(input.originalChinese);
      return { paragraphs: calls === 1 ? [...lines.slice(1), lines[0]] : lines };
    }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(calls, 3);
  assert.deepEqual(result.revision.translatedText.split('\n\n').map((text) => text.length), english(segments.join('\n\n')).map((text) => text.length));
  assert.deepEqual(result.findings, []);
});

test('a half that is still out of line is split again, down to quarters', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Shifted twice' });
  const segments = Array.from({ length: 32 }, (_, index) => `${'字'.repeat(10 + ((index * 7) % 17) * 4)}${index}`);
  seededChapter(repositories, novel, 1, segments.join('\n\n'));
  const english = (chinese) => chinese.split('\n\n').map((text) => text.replace(/字/g, 'ab '));
  let calls = 0;
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      calls += 1;
      const lines = english(input.originalChinese);
      return { paragraphs: calls <= 2 ? [...lines.slice(1), lines[0]] : lines };
    }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(calls, 5);
  assert.deepEqual(result.findings, []);
});

test('Chinese left after the first repair pass is repaired by a second pass', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Repair twice' });
  seededChapter(repositories, novel, 1, '他们到达玄天宗。\n\n第二段。');
  let asked = 0;
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate() { return { paragraphs: ['They reached 玄天宗 at dawn after a long march.', 'Second paragraph.'] }; },
    async translateFragmentTerms() { asked += 1; return asked === 1 ? new Map() : new Map([['玄天宗', 'Xuantian Sect']]); },
    async rewriteParagraphs() { return new Map(); }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(result.revision.translatedText, 'They reached Xuantian Sect at dawn after a long march.\n\nSecond paragraph.');
});

test('a chunk the provider rejects as invalid is translated in halves instead of failing the chapter', async (t) => {
  const { database, repositories } = fixture();
  t.after(() => database.close());
  const novel = repositories.novels.createNovel({ title: 'Rejected' });
  const segments = Array.from({ length: 20 }, (_, index) => `${'字'.repeat(10 + ((index * 7) % 17) * 4)}${index}`);
  seededChapter(repositories, novel, 1, segments.join('\n\n'));
  const english = (chinese) => chinese.split('\n\n').map((text) => text.replace(/字/g, 'ab '));
  let calls = 0;
  const translate = createTranslationService({ database, repositories, provider: {
    provider: 'fake',
    model: 'fake-model',
    async translate(input) {
      calls += 1;
      if (calls === 1) throw new TranslationProviderError('Ollama translation response is invalid');
      return { paragraphs: english(input.originalChinese) };
    }
  } });

  const result = await translate.translateChapter({ novelId: novel.id, chapterNumber: 1 });

  assert.equal(calls, 3);
  assert.equal(result.revision.translatedText.split('\n\n').length, 20);
});
