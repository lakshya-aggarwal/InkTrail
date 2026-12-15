import { createServeCorrector } from './serve-corrections.js';

// A bookmark or reading position is an index into this list, so everything that shows paragraphs must use it.
export const splitParagraphs = (text) => text.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);

// Turns a stored revision into what a reader or an EPUB shows: the English title, plus the novel's serve-time
// corrections and glossary terms. Stored text is never rewritten. A novel with no rules is served exactly as stored,
// so novels translated by InkTrail itself are unaffected.
export function createServedTextService(database) {
  const fingerprint = database.prepare(`
    select
      (select count(*) from corrections where novel_id = @novelId) as rules,
      (select coalesce(max(rowid), 0) from corrections where novel_id = @novelId) as last_rule,
      (select count(*) from memory_entries where novel_id = @novelId) as terms,
      (select coalesce(max(updated_at), '') from memory_entries where novel_id = @novelId) as terms_updated
  `);
  const rules = database.prepare('select source_term, from_text, to_text, unless_text from corrections where novel_id = ? order by rowid');
  const terms = database.prepare('select source_term, preferred_rendering, evidence from memory_entries where novel_id = ?');
  const revisionById = database.prepare('select translated_text, translated_title, meta_json, chapter_id from translation_revisions where id = ?');
  const latestRevision = database.prepare('select translated_text, translated_title, meta_json, chapter_id from translation_revisions where chapter_id = ? order by revision desc limit 1');
  const latestTitle = database.prepare('select translated_title from translation_revisions where chapter_id = ? and translated_title is not null order by revision desc limit 1');
  const cache = new Map();

  function correctorFor(novelId) {
    const state = fingerprint.get({ novelId });
    const key = `${state.rules}:${state.last_rule}:${state.terms}:${state.terms_updated}`;
    const cached = cache.get(novelId);
    if (cached?.key === key) return cached.corrector;
    const legacyTerms = terms.all(novelId)
      .map((row) => ({ row, evidence: safeJson(row.evidence) }))
      .filter(({ evidence }) => evidence.origin === 'legacy-glossary')
      .sort((left, right) => left.evidence.position - right.evidence.position)
      .map(({ row }) => ({ source: row.source_term, translation: row.preferred_rendering }));
    const legacyRules = rules.all(novelId).map((row) => ({
      from: row.from_text, to: row.to_text, source: row.source_term ?? undefined, unless: row.unless_text ?? undefined
    }));
    const corrector = legacyRules.length === 0 && legacyTerms.length === 0 ? null : createServeCorrector({ corrections: legacyRules, terms: legacyTerms });
    cache.set(novelId, { key, corrector });
    return corrector;
  }

  function safeJson(value) {
    try { return JSON.parse(value); } catch { return {}; }
  }

  return {
    // Returns { translatedText, translatedTitle, paragraphs, sourceParagraphs } for a chapter's newest revision (or the given one).
    // translatedTitle is null when no revision of the chapter has an English title.
    serve({ novelId, chapterId, originalText, revisionId = null }) {
      const revision = revisionId ? revisionById.get(revisionId) : latestRevision.get(chapterId);
      if (!revision) return null;
      const title = revision.translated_title ?? latestTitle.get(chapterId)?.translated_title ?? null;
      const meta = safeJson(revision.meta_json);
      // Index i of sourceParagraphs is the Chinese that paragraph i was translated from.
      const sources = meta.sourceParagraphs ?? splitParagraphs(originalText ?? '');
      const corrector = correctorFor(novelId);
      if (!corrector) return { translatedText: revision.translated_text, translatedTitle: title, paragraphs: splitParagraphs(revision.translated_text), sourceParagraphs: sources };

      const translations = meta.translationParagraphs ?? revision.translated_text.split('\n\n');
      const served = corrector.correctChapter({
        title: title ?? '',
        paragraphs: translations.map((translation, index) => ({ source: sources[index] ?? '', translation }))
      });
      const paragraphs = served.paragraphs.map((paragraph) => paragraph.translation);
      return {
        paragraphs,
        translatedText: paragraphs.join('\n\n'),
        translatedTitle: served.title || null,
        sourceParagraphs: sources
      };
    }
  };
}
