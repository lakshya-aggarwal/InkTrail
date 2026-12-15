import assert from 'node:assert/strict';
import test from 'node:test';
import { createChapterRepository } from '../../src/chapters/chapter-repository.js';
import { openDatabase } from '../../src/db/database.js';
import { migrate } from '../../src/db/migrate.js';
import { NotFoundError, ValidationError } from '../../src/domain/errors.js';
import { createMemoryRepository } from '../../src/memory/memory-repository.js';
import { createNovelRepository } from '../../src/novels/novel-repository.js';
import { createQualityFindingRepository } from '../../src/translation/quality-finding-repository.js';

function repositories() {
  const database = openDatabase({ databasePath: ':memory:' });
  migrate(database);
  const clock = () => new Date('2026-10-13T00:00:00.000Z');
  return {
    database,
    novels: createNovelRepository(database, clock),
    chapters: createChapterRepository(database, clock),
    findings: createQualityFindingRepository(database, clock),
    memory: createMemoryRepository(database, clock)
  };
}

function seed(repositories) {
  const firstNovel = repositories.novels.createNovel({ title: 'First' });
  const secondNovel = repositories.novels.createNovel({ title: 'Second' });
  const firstChapter = repositories.chapters.recordChapter({ novelId: firstNovel.id, chapterNumber: 1, title: 'One', originalText: 'Chinese one' });
  const secondChapter = repositories.chapters.recordChapter({ novelId: secondNovel.id, chapterNumber: 1, title: 'One', originalText: 'Chinese two' });
  const firstRevision = repositories.chapters.addTranslationRevision({ chapterId: firstChapter.id, translatedText: 'First translation', provider: 'test', model: 'test' });
  const secondRevision = repositories.chapters.addTranslationRevision({ chapterId: secondChapter.id, translatedText: 'Second translation', provider: 'test', model: 'test' });
  return { firstNovel, secondNovel, firstChapter, secondChapter, firstRevision, secondRevision };
}

test('quality findings and verified memory stay within their novel', (t) => {
  const fixture = repositories();
  t.after(() => fixture.database.close());
  const { firstNovel, secondNovel, firstRevision, secondRevision } = seed(fixture);

  const finding = fixture.findings.recordQualityFinding({
    novelId: firstNovel.id,
    translationRevisionId: firstRevision.id,
    kind: 'untranslated_chinese',
    details: 'Chinese remains'
  });
  fixture.memory.saveVerifiedMemoryEntry({
    novelId: firstNovel.id,
    sourceTerm: '师兄',
    preferredRendering: 'senior brother',
    semanticScope: 'sect relationship',
    evidence: 'Chapter 1',
    confidence: 1
  });
  fixture.memory.saveVerifiedMemoryEntry({
    novelId: secondNovel.id,
    sourceTerm: '师兄',
    preferredRendering: 'elder brother',
    semanticScope: 'sect relationship',
    evidence: 'Chapter 1',
    confidence: 0.8
  });

  assert.deepEqual(fixture.findings.listQualityFindings({ novelId: firstNovel.id, translationRevisionId: firstRevision.id }), [finding]);
  assert.deepEqual(fixture.memory.listVerifiedMemoryEntries(firstNovel.id).map(({ preferredRendering }) => preferredRendering), ['senior brother']);
  assert.deepEqual(fixture.memory.listVerifiedMemoryEntries(secondNovel.id).map(({ preferredRendering }) => preferredRendering), ['elder brother']);
  assert.throws(() => fixture.findings.recordQualityFinding({ novelId: firstNovel.id, translationRevisionId: secondRevision.id, kind: 'gap', details: 'gap' }), NotFoundError);
  assert.throws(() => fixture.memory.saveVerifiedMemoryEntry({ novelId: firstNovel.id, sourceTerm: 'term', preferredRendering: 'word', semanticScope: 'scope', evidence: 'evidence', confidence: 2 }), ValidationError);
});
