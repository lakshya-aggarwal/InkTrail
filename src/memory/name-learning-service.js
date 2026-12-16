import { randomUUID } from 'node:crypto';
import { NotFoundError, TranslationProviderError, ValidationError } from '../domain/errors.js';
import { createServedTextService } from '../corrections/served-text.js';
import { DEFAULT_CHUNK_SEGMENTS, chunkSegments, readTranslationProfile, splitSegments } from '../translation/chunking.js';

const NAME_TYPES = new Set(['name', 'title', 'place', 'sect', 'term']);
const HAN_NAME = /^[㐀-鿿]{2,10}$/;
const HAN = /[㐀-鿿]/;
const MAX_RENDERING_CHARS = 60;
// The legacy names.js auto rule: a person seen in enough chapters, with a clear majority for one plain pinyin suggestion.
// One more condition here, because one click applies it to a whole novel: when the translations wrote the name, their most
// common rendering must be that suggestion. On God of War's legacy names the plain rule would have turned
// "Boyao True God" into "Bo Yao Zhen Shen" and corrected "Brother Xiaosa" (another character) to "San Shi San Ge".
const PLAIN_NAME = /^[A-Z][a-z']*(?:[ -][A-Z][a-z']*)*$/;
const MIN_CONSISTENT_CHAPTERS = 3;
const MIN_MAJORITY = 0.6;
// A novel imported from the legacy reader brings thousands of undecided names; the page shows the most frequent ones.
const LIST_LIMIT = 50;
// Ollama being unreachable is worth waiting out. Any other failure, a timeout included, skips the part: retrying a part
// that times out would hold the model for the whole timeout on every idle moment.
const TRANSIENT_FAILURE = /request failed|unsuccessful/;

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

// "XUANYUAN QINGTIAN" -> "Xuanyuan Qingtian"
const unshout = (text) => (/[a-z]/.test(text) ? text : text.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()));

// Keeps the model's answers that name something really in this chapter and not yet known, as the legacy reader did.
export function acceptLearnedNames(items, { chinese, english, known }) {
  const lowerEnglish = english.toLowerCase();
  const accepted = new Map();
  for (const item of items) {
    const sourceTerm = String(item?.chinese ?? '').trim();
    const suggested = unshout(String(item?.suggested ?? '').trim());
    if (!HAN_NAME.test(sourceTerm) || known.has(sourceTerm) || !chinese.includes(sourceTerm) || accepted.has(sourceTerm)) continue;
    if (!suggested || suggested.length > MAX_RENDERING_CHARS || HAN.test(suggested)) continue;
    // A rendering the translation does not contain was invented by the extraction, not used by the translation.
    const used = String(item?.english ?? '').trim();
    accepted.set(sourceTerm, {
      sourceTerm,
      suggested,
      used: used && used.length <= MAX_RENDERING_CHARS && !HAN.test(used) && lowerEnglish.includes(used.toLowerCase()) ? used : '',
      type: NAME_TYPES.has(item?.type) ? item.type : 'term',
      gender: item?.gender === 'male' || item?.gender === 'female' ? item.gender : ''
    });
  }
  return [...accepted.values()];
}

// A rendering becomes a correction only if it is a name-like phrase that cannot overlap the approved name: replacing
// "Xiaosa" inside "Brother Xiaosa" would produce "Brother Brother Xiaosa". From the legacy names.js.
export function correctableRendering(rendering, english) {
  if (!rendering || rendering === english || rendering.length < 3 || !/[A-Z]/.test(rendering) || HAN.test(rendering)) return false;
  const a = rendering.toLowerCase();
  const b = english.toLowerCase();
  return !a.includes(b) && !b.includes(a);
}

export function createNameLearningService({ database, repositories, provider, clock = () => new Date() }) {
  const served = createServedTextService(database);
  const forgetCorrections = database.prepare("delete from corrections where novel_id = ? and source_term = ? and origin = 'learned'");
  const addCorrection = database.prepare("insert into corrections (id, novel_id, source_term, from_text, to_text, origin, created_at) values (?, ?, ?, ?, ?, 'learned', ?)");
  const setProfileList = database.prepare("update novels set translation_profile_json = json_set(translation_profile_json, '$.' || ?, json(?)) where id = ?");

  function describe(group) {
    const votes = group.suggestions.reduce((sum, [, count]) => sum + count, 0);
    const [suggested = '', topVotes = 0] = group.suggestions[0] ?? [];
    const type = group.types[0]?.[0] ?? 'term';
    const chapterCount = group.chapterNumbers.length;
    const translationsAgree = group.renderings.length === 0 || group.renderings[0][0].toLowerCase() === suggested.toLowerCase();
    return {
      sourceTerm: group.sourceTerm,
      suggested,
      usedRenderings: group.renderings.map(([text, count]) => ({ text, count })),
      type,
      // A gender is trusted only when every chapter that gave one agrees, and at least two did.
      gender: group.genders.length === 1 && group.genders[0][1] >= 2 ? group.genders[0][0] : '',
      chapterCount,
      consistent: chapterCount >= MIN_CONSISTENT_CHAPTERS && votes > 0 && topVotes / votes >= MIN_MAJORITY && type === 'name' && PLAIN_NAME.test(suggested) && translationsAgree
    };
  }

  function allUndecided(novelId) {
    repositories.novels.getNovel(novelId);
    return repositories.learnedNames.listUndecided(novelId).map(describe);
  }

  function list(novelId) {
    const items = allUndecided(novelId);
    return {
      items: items.slice(0, LIST_LIMIT),
      total: items.length,
      consistentCount: items.filter((item) => item.consistent).length,
      queued: repositories.learnedNames.queuedCount(novelId)
    };
  }

  function undecided(novelId, sourceTerm) {
    if (typeof sourceTerm !== 'string' || !sourceTerm.trim()) throw new ValidationError('sourceTerm is required');
    const item = allUndecided(novelId).find((entry) => entry.sourceTerm === sourceTerm.trim());
    if (!item) throw new NotFoundError('learned name not found');
    return item;
  }

  // Approved names join the novel's memory; a gender goes to the profile list the prompt and pronoun repair read. With
  // corrections, each other rendering the translations used becomes a serve-time correction, so chapters translated before
  // read the same. Only a name the reader approved by hand gets them: some names are also ordinary words (利刃 "sharp
  // blade"), and a bulk approval would rewrite "Blade" across a whole novel.
  function approveItem(novelId, item, rendering, { corrections }) {
    if (corrections) {
      forgetCorrections.run(novelId, item.sourceTerm);
      const now = clock().toISOString();
      for (const { text } of item.usedRenderings) {
        if (correctableRendering(text, rendering)) addCorrection.run(randomUUID(), novelId, item.sourceTerm, text, rendering, now);
      }
    }
    repositories.memory.saveVerifiedMemoryEntry({
      novelId,
      sourceTerm: item.sourceTerm,
      preferredRendering: rendering,
      semanticScope: item.type,
      evidence: `learned from ${item.chapterCount} chapter${item.chapterCount === 1 ? '' : 's'}, approved in novel settings`,
      confidence: 1
    });
    if (item.gender) {
      const key = item.gender === 'female' ? 'femaleTerms' : 'maleTerms';
      const terms = readTranslationProfile(database, novelId)[key] ?? [];
      if (!terms.includes(item.sourceTerm)) setProfileList.run(key, JSON.stringify([...terms, item.sourceTerm]), novelId);
    }
    repositories.learnedNames.decide(novelId, item.sourceTerm, 'approved');
  }

  return {
    list,

    approve(novelId, { sourceTerm, rendering } = {}) {
      const item = undecided(novelId, sourceTerm);
      const english = typeof rendering === 'string' ? rendering.trim() : '';
      if (!english || english.length > MAX_RENDERING_CHARS || HAN.test(english)) throw new ValidationError(`rendering must be English text of at most ${MAX_RENDERING_CHARS} characters`);
      withinTransaction(database, () => approveItem(novelId, item, english, { corrections: true }));
      return list(novelId);
    },

    reject(novelId, { sourceTerm } = {}) {
      const item = undecided(novelId, sourceTerm);
      repositories.learnedNames.decide(novelId, item.sourceTerm, 'rejected');
      return list(novelId);
    },

    approveConsistent(novelId) {
      const consistent = allUndecided(novelId).filter((item) => item.consistent);
      withinTransaction(database, () => consistent.forEach((item) => approveItem(novelId, item, item.suggested, { corrections: false })));
      return { approved: consistent.length, ...list(novelId) };
    },

    // Reads the newest queued revision for names. Returns false when there was nothing to do. shouldContinue is asked
    // before every model call, so a reader opening a chapter never waits behind a whole chapter of learning.
    async learnNext({ shouldContinue = () => true } = {}) {
      if (typeof provider.learnNames !== 'function') return false;
      const queued = repositories.learnedNames.newestQueued();
      if (!queued) return false;
      const { novelId, chapterId, chapterNumber, translatedTitle, revisionId, originalText } = queued;
      const english = served.serve({ novelId, chapterId, originalText, revisionId })?.paragraphs ?? [];
      const sources = splitSegments(originalText);
      const known = new Set([
        ...repositories.memory.listVerifiedMemoryEntries(novelId).map((entry) => entry.sourceTerm),
        ...repositories.learnedNames.decidedTerms(novelId)
      ]);
      const { model } = readTranslationProfile(database, novelId);
      const names = [];
      let offset = 0;
      for (const chunk of chunkSegments(sources, DEFAULT_CHUNK_SEGMENTS)) {
        if (!shouldContinue()) return true;
        const pairs = chunk.map((chinese, index) => ({ chinese, english: english[offset + index] ?? '' }));
        offset += chunk.length;
        let items;
        try {
          items = await provider.learnNames(pairs, { model, known: [...known] });
        } catch (error) {
          if (error instanceof TranslationProviderError && TRANSIENT_FAILURE.test(error.message)) throw error;
          items = [];
        }
        const accepted = acceptLearnedNames(items, { chinese: chunk.join('\n'), english: pairs.map((pair) => pair.english).join('\n'), known });
        accepted.forEach((name) => known.add(name.sourceTerm));
        names.push(...accepted);
      }
      if (!shouldContinue()) return true;
      repositories.learnedNames.recordChapter({ novelId, chapterNumber, translatedTitle, revisionId, names });
      return true;
    }
  };
}
