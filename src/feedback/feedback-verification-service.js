import { randomUUID } from 'node:crypto';
import { ConflictError, ValidationError } from '../domain/errors.js';
import { readTranslationProfile } from '../translation/chunking.js';

export const FEEDBACK_PICK_LIMIT = 20;
const MAX_FEEDBACK_CHARS = 2_000;
const MAX_TERM_CHARS = 80;
const HAN = /[㐀-鿿]/;
const SECT_RANKS = ['师弟', '师妹', '师兄', '师姐'];

// A feedback correction is about one chapter, so it stays tied to one Chinese term and only applies where that term
// appears. A sentence-long source becomes its sect rank when it has one; any other unusable source drops the change.
export function cleanFeedbackSource(value) {
  const source = String(value ?? '').trim();
  const rank = SECT_RANKS.find((term) => source.includes(term));
  if (rank) return rank;
  return /^[㐀-鿿]{1,12}$/.test(source) ? source : null;
}

const straightenQuotes = (text) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

// The model's quote of the English, found in the chapter as served (curly or straight quotes alike) and returned in
// the chapter's own characters, so the stored correction matches exactly. Null when the chapter has no such text.
export function actualChapterText(paragraphs, correction) {
  const wanted = straightenQuotes(String(correction.from));
  for (const paragraph of paragraphs) {
    if (correction.source && !paragraph.source.includes(correction.source)) continue;
    const at = straightenQuotes(paragraph.translation).indexOf(wanted);
    if (at !== -1) return paragraph.translation.slice(at, at + wanted.length);
  }
  return null;
}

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

export function createFeedbackVerificationService({ database, repositories, provider, clock = () => new Date() }) {
  const correctionExists = database.prepare('select 1 from corrections where novel_id = ? and source_term = ? and from_text = ? and to_text = ?');
  const addCorrection = database.prepare("insert into corrections (id, novel_id, source_term, from_text, to_text, origin, created_at) values (?, ?, ?, ?, ?, 'feedback', ?)");
  const setProfileList = database.prepare("update novels set translation_profile_json = json_set(translation_profile_json, '$.' || ?, json(?)) where id = ?");
  let inFlight = 0;

  function servedChapter(novelId, chapterNumber) {
    const chapter = repositories.chapters.getReaderChapter(novelId, Number(chapterNumber));
    if (!chapter.translationRevisionId) throw new ConflictError('this chapter has no English to check yet');
    const served = repositories.served.serve({ novelId, chapterId: chapter.id, originalText: chapter.originalText, revisionId: chapter.translationRevisionId });
    return {
      title: served.translatedTitle ?? chapter.title,
      paragraphs: served.paragraphs.map((translation, index) => ({ source: served.sourceParagraphs[index] ?? '', translation }))
    };
  }

  // Returns how many corrections, memory entries and gender changes were new.
  function remember(novelId, verification) {
    let saved = 0;
    const now = clock().toISOString();
    for (const correction of verification.corrections) {
      const source = cleanFeedbackSource(correction.source);
      if (!source || correctionExists.get(novelId, source, correction.from, correction.to)) continue;
      addCorrection.run(randomUUID(), novelId, source, correction.from, String(correction.to), now);
      saved += 1;
    }
    const memory = repositories.memory.listVerifiedMemoryEntries(novelId);
    for (const term of verification.terms) {
      const source = cleanFeedbackSource(term.source);
      const english = String(term.translation).trim();
      if (!source || !english || english.length > MAX_TERM_CHARS || HAN.test(english)) continue;
      if (term.gender) {
        const profile = readTranslationProfile(database, novelId);
        const [key, other] = term.gender === 'female' ? ['femaleTerms', 'maleTerms'] : ['maleTerms', 'femaleTerms'];
        if (!(profile[key] ?? []).includes(source)) {
          setProfileList.run(key, JSON.stringify([...(profile[key] ?? []), source]), novelId);
          saved += 1;
        }
        if ((profile[other] ?? []).includes(source)) setProfileList.run(other, JSON.stringify(profile[other].filter((item) => item !== source)), novelId);
      }
      const known = memory.filter((entry) => entry.sourceTerm === source);
      // Gender feedback is about the character, not the spelling of their name: a known name keeps its English.
      if ((term.gender && known.length > 0) || known.some((entry) => entry.preferredRendering === english)) continue;
      repositories.memory.saveVerifiedMemoryEntry({
        novelId,
        sourceTerm: source,
        preferredRendering: english,
        semanticScope: String(term.type ?? '').trim() || 'feedback',
        evidence: `reader feedback: ${String(term.note ?? '').trim() || verification.summary || 'accepted'}`,
        confidence: 1
      });
      saved += 1;
    }
    return saved;
  }

  return {
    inFlight: () => inFlight,

    // The legacy reader's feedback: the model checks the reader's words against the Chinese and, when it agrees,
    // its corrections and terms are remembered for the whole novel. The chapter then reads corrected on its next load.
    async checkFeedback({ novelId, chapterNumber, feedback, paragraphs: picks = [] }) {
      const text = typeof feedback === 'string' ? feedback.trim() : '';
      if (!text || text.length > MAX_FEEDBACK_CHARS) throw new ValidationError(`feedback must be 1 to ${MAX_FEEDBACK_CHARS} characters`);
      if (!Array.isArray(picks)) throw new ValidationError('paragraphs must be a list of paragraph numbers');
      const chapter = servedChapter(novelId, chapterNumber);
      const picked = [...new Set(picks.map(Number))]
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= chapter.paragraphs.length)
        .sort((a, b) => a - b)
        .slice(0, FEEDBACK_PICK_LIMIT);
      inFlight += 1;
      let verification;
      try {
        verification = await provider.verifyFeedback(chapter, { feedback: text, picked }, { model: readTranslationProfile(database, novelId).model });
      } finally {
        inFlight -= 1;
      }
      // A correction quoting English the chapter does not have would be saved but change nothing.
      const corrections = verification.corrections.flatMap((correction) => {
        const from = actualChapterText(chapter.paragraphs, correction);
        return from === null ? [] : [{ ...correction, from }];
      });
      const accepted = { ...verification, corrections };
      const saved = verification.accepted ? withinTransaction(database, () => remember(novelId, accepted)) : 0;
      return {
        accepted: verification.accepted,
        summary: verification.summary,
        corrections,
        ignoredCorrections: verification.corrections.length - corrections.length,
        terms: verification.terms,
        saved
      };
    }
  };
}
