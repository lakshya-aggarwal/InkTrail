// Repairs Chinese characters the model left inside an English translation. Ported from the legacy reader so the
// same chapters come out the same way. Model calls are injected: translateTerms(Map term -> Chinese sentence)
// resolves to Map term -> English, rewriteParagraphs([{ id, source, translation }]) to Map id -> English paragraph.
const HAN = /[㐀-鿿]/;
const HAN_RUNS = /[㐀-鿿]+/g;

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lowerWords = (text) => text.toLowerCase().match(/[a-z]+/g) ?? [];

export function hasChinese(paragraphs) {
  return paragraphs.some((paragraph) => HAN.test(paragraph));
}

// "involves损耗 (loss/damage)" becomes "involves loss": the model already gave the English, so keep only that.
export function dropParentheticalChinese(paragraphs) {
  return paragraphs.map((paragraph) => paragraph.replace(
    /(\S?)[㐀-鿿]+\s*[（(]([^)）㐀-鿿]{1,60})[)）]/g,
    (_, before, english) => `${before}${before && !/\s/.test(before) ? ' ' : ''}${english.split('/')[0].trim()}`
  ));
}

function repeatsNeighbourWords(replacement, before, after) {
  const nearby = new Set([...lowerWords(before).slice(-3), ...lowerWords(after).slice(0, 3)]);
  return lowerWords(replacement).some((word) => word.length >= 3 && nearby.has(word));
}

// Substitutes translated terms in code so the rest of each sentence cannot change. An occurrence whose replacement
// would repeat the words around it, or that sits inside an English word ("默契ly"), is left for the paragraph rewrite.
export function applyFragmentTranslations(paragraphs, fragments) {
  const terms = fragments
    .filter(({ term, translation }) => typeof term === 'string' && typeof translation === 'string' && translation.trim() && translation.length <= 80 && !HAN.test(translation))
    .map(({ term, translation }) => ({ term, translation: translation.trim() }))
    .sort((a, b) => b.term.length - a.term.length);
  return paragraphs.map((paragraph) => terms.reduce((current, { term, translation }) => current.replace(
    new RegExp(`([A-Za-z0-9])?${escapeRegExp(term)}([A-Za-z0-9])?`, 'g'),
    (match, before = '', after = '', offset, whole) => {
      const start = offset + before.length;
      if (/[a-z]/.test(after) || repeatsNeighbourWords(translation, whole.slice(Math.max(0, start - 80), start), whole.slice(start + term.length, start + term.length + 80))) return match;
      return `${before ? `${before} ` : ''}${translation}${after ? ` ${after}` : ''}`;
    }
  ), paragraph));
}

// A rewrite far shorter or longer than the paragraph it fixes has dropped or invented content.
export function acceptableRewrite(original, rewrite) {
  if (typeof rewrite !== 'string' || HAN.test(rewrite)) return false;
  const english = original.replace(HAN_RUNS, '').length;
  const chinese = original.length - english;
  return rewrite.length >= english * 0.8 && rewrite.length <= (english + chinese * 4) * 1.3 + 40;
}

// Returns { paragraphs, repaired } and never throws: a failed model call keeps what was repaired so far.
export async function repairChineseFragments({ sourceSegments, paragraphs, translateTerms, rewriteParagraphs }) {
  const examples = new Map();
  paragraphs.forEach((paragraph, index) => {
    for (const term of paragraph.match(HAN_RUNS) ?? []) if (!examples.has(term)) examples.set(term, sourceSegments[index] ?? '');
  });
  if (examples.size === 0) return { paragraphs, repaired: false };

  let result = dropParentheticalChinese(paragraphs);
  try {
    if (hasChinese(result)) {
      const english = await translateTerms(examples);
      result = applyFragmentTranslations(result, [...english].map(([term, translation]) => ({ term, translation })));
    }
    const leftovers = result
      .map((translation, index) => ({ id: `p${index}`, source: sourceSegments[index] ?? '', translation }))
      .filter((item) => HAN.test(item.translation));
    if (leftovers.length > 0) {
      const rewrites = await rewriteParagraphs(leftovers);
      const originals = new Map(leftovers.map((item) => [item.id, item.translation]));
      result = result.map((paragraph, index) => {
        const rewrite = rewrites.get(`p${index}`);
        return rewrite !== undefined && acceptableRewrite(originals.get(`p${index}`) ?? '', rewrite) ? rewrite.trim() : paragraph;
      });
    }
  } catch {
    // The quality checker still flags whatever remains.
  }
  return { paragraphs: result, repaired: result.some((paragraph, index) => paragraph !== paragraphs[index]) };
}
