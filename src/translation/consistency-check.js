import { hasChinese } from './repair-chinese.js';

// Ported from the legacy reader's checkTranslationConsistency: hints a reader can act on, run on the text as served.
export const MAX_WARNINGS = 80;
const SECT_RANK_SOURCE = /师[兄姐弟妹]/;
const SECT_RANK_ENGLISH = /\b(senior|junior)\s+(brother|sister)s?\b/i;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A substring match, so "sword" already finds "swords"; "divine ability" also finds "divine abilities".
function renderingPattern(rendering) {
  const words = rendering.trim().split(/\s+/).map(escapeRegExp);
  const last = words.pop();
  return new RegExp([...words, last.replace(/y$/i, '(?:y|ies)')].join('\\s+'), 'i');
}

export function checkConsistency({ paragraphs, sourceParagraphs = [], terms = [] }) {
  // Longest first, and each found term is masked, so 光海 inside 神光海 is not checked on its own.
  const renderings = new Map();
  for (const { sourceTerm, preferredRendering } of terms) {
    renderings.set(sourceTerm, [...(renderings.get(sourceTerm) ?? []), { rendering: preferredRendering, pattern: renderingPattern(preferredRendering) }]);
  }
  const ordered = [...renderings].sort(([left], [right]) => right.length - left.length);
  const warnings = new Set();
  paragraphs.forEach((text, index) => {
    const number = index + 1;
    const source = sourceParagraphs[index] ?? '';
    if (hasChinese([text])) warnings.add(`Paragraph ${number} still contains Chinese characters.`);
    if (source && !SECT_RANK_SOURCE.test(source) && SECT_RANK_ENGLISH.test(text)) {
      warnings.add(`Paragraph ${number} names a sect rank (senior/junior brother/sister) but the Chinese has no 师兄/师姐/师弟/师妹.`);
    }
    let unmatched = source;
    for (const [sourceTerm, choices] of ordered) {
      if (!unmatched.includes(sourceTerm)) continue;
      unmatched = unmatched.replaceAll(sourceTerm, '\u0000');
      if (!choices.some(({ pattern }) => pattern.test(text))) warnings.add(`Paragraph ${number} may not use ${choices[0].rendering} for ${sourceTerm}.`);
    }
  });
  return [...warnings].slice(0, MAX_WARNINGS);
}
