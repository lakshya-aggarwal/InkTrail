import { ConflictError, TranslationProviderError } from '../domain/errors.js';
import { CARRYOVER_SEGMENTS, DEFAULT_CHUNK_SEGMENTS, chunkSegments, memoryPresentIn, readTranslationProfile, splitSegments } from './chunking.js';
import { promptVersionFor } from './prompt-version.js';
import { repairPronouns } from './pronouns.js';
import { repairNumbers } from './numbers.js';
import { hasChinese, repairChineseFragments } from './repair-chinese.js';
import { alignmentProblem } from './alignment-check.js';
import { checkTranslationQuality } from './quality-checker.js';

function withinTransaction(database, action) {
  database.exec('begin immediate');
  try {
    const result = action();
    database.exec('commit');
    return result;
  } catch (error) {
    database.exec('rollback');
    throw error;
  }
}

const MIN_HALF_SEGMENTS = 8;
const MAX_SPLIT_DEPTH = 2;

export function createTranslationService({ database, repositories, provider, qualityChecker = checkTranslationQuality }) {
  return {
    // True when this chapter already has a translation from this model and the novel's current prompt.
    translationIsCurrent({ novelId, chapterNumber, model = provider.model }) {
      const chapter = repositories.chapters.getSourcedChapter(novelId, chapterNumber);
      return repositories.chapters.hasRevisionFor(chapter.id, model, promptVersionFor(readTranslationProfile(database, novelId)));
    },

    async listModels() {
      if (typeof provider.listModels !== 'function') throw new TranslationProviderError('translation model list is unavailable');
      return { items: await provider.listModels(), defaultModel: provider.model };
    },

    // onlyIfUntranslated keeps an English revision that appeared while this one was being made, as a claimed job does.
    async translateChapter({ novelId, chapterNumber, claim = null, model: model_ = undefined, onlyIfUntranslated = false }) {
      if (repositories.library && !repositories.library.getLanguage(novelId).needsTranslation) throw new ConflictError('this novel is already in English');
      const chapter = repositories.chapters.getSourcedChapter(novelId, chapterNumber);
      const priorContext = repositories.chapters.listPriorSourcedOriginalTexts(novelId, chapterNumber);
      const verifiedMemory = repositories.memory.listVerifiedMemoryEntries(novelId);
      const profile = readTranslationProfile(database, novelId);
      const chunkSize = Number.isInteger(profile.chunkSegments) && profile.chunkSegments >= 10 ? profile.chunkSegments : DEFAULT_CHUNK_SEGMENTS;
      const chunks = chunkSegments(splitSegments(chapter.originalText), chunkSize);
      const paragraphs = [];
      let model = model_;
      // A chunk the model answers badly twice (the provider rejects it as invalid) is translated as two halves instead of failing the chapter.
      const translateChunk = async (chunk, storyContext) => {
        try {
          return await translateWhole(chunk, storyContext);
        } catch (error) {
          if (!(error instanceof TranslationProviderError) || !/response is invalid/.test(error.message) || chunk.length < 2 * MIN_HALF_SEGMENTS) throw error;
          const middle = Math.ceil(chunk.length / 2);
          const first = await translateChunk(chunk.slice(0, middle), storyContext);
          const second = await translateChunk(chunk.slice(middle), first.paragraphs.slice(-CARRYOVER_SEGMENTS));
          return { ...second, paragraphs: [...first.paragraphs, ...second.paragraphs] };
        }
      };
      const translateWhole = (chunk, storyContext) => {
        const text = chunk.join('\n\n');
        return provider.translate({
          originalChinese: chunks.length === 1 && chunk === chunks[0] ? chapter.originalText : text,
          priorContext,
          verifiedMemory: profile.filterGlossary ? memoryPresentIn(verifiedMemory, text) : verifiedMemory,
          ...(storyContext.length === 0 ? {} : { storyContext }),
          ...(profile.styleNotes ? { styleNotes: profile.styleNotes } : {}),
          ...(model_ === undefined ? {} : { model: model_ })
        });
      };
      // Retranslates a misaligned chunk in halves, and a half that is still misaligned in quarters, down to MIN_HALF_SEGMENTS.
      // The split is kept only when the joined result lines up; otherwise the original answer stands for the quality checker to flag.
      const splitWhileMisaligned = async (chunk, part, context, depth) => {
        if (depth === 0 || chunk.length < 2 * MIN_HALF_SEGMENTS || !alignmentProblem(chunk, part.paragraphs)) return part;
        const middle = Math.ceil(chunk.length / 2);
        let first = await translateChunk(chunk.slice(0, middle), context);
        first = await splitWhileMisaligned(chunk.slice(0, middle), first, context, depth - 1);
        let second = await translateChunk(chunk.slice(middle), first.paragraphs.slice(-CARRYOVER_SEGMENTS));
        second = await splitWhileMisaligned(chunk.slice(middle), second, first.paragraphs.slice(-CARRYOVER_SEGMENTS), depth - 1);
        const joined = [...first.paragraphs, ...second.paragraphs];
        return alignmentProblem(chunk, joined) ? part : { ...second, paragraphs: joined };
      };
      for (const chunk of chunks) {
        let part = await translateChunk(chunk, paragraphs.slice(-CARRYOVER_SEGMENTS));
        // The pinned paragraph count hides a shift by merging elsewhere, so a misaligned chunk is retranslated in halves.
        part = await splitWhileMisaligned(chunk, part, paragraphs.slice(-CARRYOVER_SEGMENTS), MAX_SPLIT_DEPTH);
        paragraphs.push(...part.paragraphs);
        model = part.model ?? model;
      }
      const translation = { paragraphs, model };
      if (profile.repairChinese !== false && typeof provider.translateFragmentTerms === 'function' && typeof provider.rewriteParagraphs === 'function') {
        const repairModel = model_ ?? model;
        const terms = (examples) => provider.translateFragmentTerms(examples, { model: repairModel, verifiedMemory });
        // A second pass picks up what the first left behind (the model's answer varies between calls).
        for (let pass = 0; pass < 2 && hasChinese(translation.paragraphs); pass += 1) {
          const repaired = await repairChineseFragments({
            sourceSegments: splitSegments(chapter.originalText),
            paragraphs: translation.paragraphs,
            translateTerms: terms,
            rewriteParagraphs: (items) => provider.rewriteParagraphs(items, { model: repairModel })
          });
          translation.paragraphs = repaired.paragraphs;
        }
      }
      if (profile.repairNumbers !== false && typeof provider.fixNumbers === 'function') {
        const fixed = await repairNumbers({
          sourceSegments: splitSegments(chapter.originalText),
          paragraphs: translation.paragraphs,
          fixNumbers: (items) => provider.fixNumbers(items, { model: model_ ?? model })
        });
        translation.paragraphs = fixed.paragraphs;
      }
      // Opt-in: only for authors who write 它/祂 for people. femaleTerms lists Chinese names whose renderings are female.
      if (profile.repairPronouns && typeof provider.decidePronouns === 'function') {
        const femaleNames = verifiedMemory.filter((entry) => (profile.femaleTerms ?? []).includes(entry.sourceTerm)).map((entry) => entry.preferredRendering);
        const decided = await repairPronouns({
          sourceSegments: splitSegments(chapter.originalText),
          paragraphs: translation.paragraphs,
          femaleNames,
          decide: (prompt) => provider.decidePronouns(prompt, { model: model_ ?? model })
        });
        translation.paragraphs = decided.paragraphs;
      }
      const findings = qualityChecker({ originalChinese: chapter.originalText, paragraphs: translation.paragraphs });

      return withinTransaction(database, () => {
        if (claim !== null) {
          if (!repositories.jobs) throw new ConflictError('translation job claim is no longer active');
          repositories.jobs.assertActiveTranslationClaim({
            novelId,
            jobId: claim.jobId,
            claimToken: claim.claimToken,
            chapterId: chapter.id
          });
        }
        if (claim !== null || onlyIfUntranslated) {
          const revision = repositories.chapters.listTranslationRevisions(chapter.id).at(-1);
          if (revision) {
            return { status: 'checkpoint_complete', revision, findings: [] };
          }
        }
        // The stored revision also carries meta and a title; callers of this service keep the plain revision shape.
        const { meta: _meta, translatedTitle: _title, ...revision } = repositories.chapters.addTranslationRevision({
          chapterId: chapter.id,
          translatedText: translation.paragraphs.join('\n\n'),
          provider: provider.provider,
          model: translation.model ?? provider.model,
          meta: { promptVersion: promptVersionFor(profile) }
        });
        return {
          revision,
          findings: findings.map((finding) => repositories.findings.recordQualityFinding({
            novelId,
            translationRevisionId: revision.id,
            ...finding
          }))
        };
      });
    }
  };
}
