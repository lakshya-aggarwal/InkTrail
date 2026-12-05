// Serve-time translation corrections, ported from the legacy reader (WebNovels server.js applyGlossaryCorrections).
// Corrections and glossary terms are applied when a chapter is served or exported and are never stored in the text,
// so fixing or removing a rule fixes every chapter. Rule order is significant: rules apply in the order given.

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Matches whole words only, so a correction for "he" never rewrites "the".
function correctionPattern(from) {
  const start = /^[A-Za-z0-9]/.test(from) ? '(?<![A-Za-z0-9])' : '';
  const end = /[A-Za-z0-9]$/.test(from) ? '(?![A-Za-z0-9])' : '';
  return new RegExp(`${start}${escapeRegExp(from)}${end}`, 'g');
}

function replaceMemoryTerms(value, source, terms) {
  return terms.reduce((text, term) => {
    if (!term.source || !term.translation || !String(source || '').includes(term.source)) return text;
    const pattern = new RegExp(`([A-Za-z0-9])?${escapeRegExp(term.source)}([A-Za-z0-9])?`, 'g');
    return text.replace(pattern, (_, before = '', after = '') => (
      `${before ? `${before} ` : ''}${term.translation}${after ? ` ${after}` : ''}`
    ));
  }, value);
}

// The model often turns friendly address and blood relations into sect ranks (叶老弟 -> "Junior Brother Ye").
// Sect ranks are only right when the Chinese says 师兄/师姐/师弟/师妹, so otherwise they are swapped for what
// the Chinese actually says. The first rule whose Chinese evidence is present wins for each English phrase.
const RELATION_FIXES = [
  ['senior brother', /老哥/, 'old brother'],
  ['senior brother', /老兄|兄台|贤兄|[一-鿿]兄(?![弟长])/, 'brother'],
  ['senior brother', /哥哥|大哥|兄长/, 'elder brother'],
  ['junior brother', /老弟|小弟/, 'little brother'],
  ['junior brother', /弟弟/, 'younger brother'],
  ['senior sister', /姐姐|大姐/, 'elder sister'],
  ['junior sister', /妹妹|小妹/, 'younger sister']
];

function matchRelationCase(matched, replacement) {
  const matchedWords = matched.split(' ');
  return replacement.split(' ').map((word, at) => (
    /^[A-Z]/.test(matchedWords[at] || '') ? word[0].toUpperCase() + word.slice(1) : word
  )).join(' ');
}

function repairRelationWords(text, source) {
  if (/师[兄姐弟妹]/.test(source)) return text;
  return RELATION_FIXES.reduce((current, [phrase, evidence, replacement]) => (
    evidence.test(source)
      ? current.replace(new RegExp(`\\b${phrase}\\b`, 'gi'), (matched) => matchRelationCase(matched, replacement))
      : current
  ), text);
}

// corrections: [{ from, to, source?, unless? }] in rule order. terms: [{ source, translation }] in glossary order.
// Patterns compile once per corrector, not once per paragraph (a full export has 300,000 paragraphs).
export function createServeCorrector({ corrections = [], terms = [] }) {
  const rules = corrections.filter((correction) => correction.from)
    .map((correction) => ({ ...correction, pattern: correctionPattern(correction.from) }));

  function correctText(value, source = '') {
    const corrected = rules.reduce((text, rule) => (
      (rule.source && !String(source || '').includes(rule.source))
      // `unless` keeps a rule off paragraphs that also name something it would wrongly rewrite (a True God beside a Qian God).
      || (rule.unless && String(source || '').includes(rule.unless))
      || !text.includes(rule.from)
        ? text
        : text.replace(rule.pattern, () => rule.to)
    ), String(value || ''));
    return replaceMemoryTerms(corrected, source, terms).replaceAll('—', ' - ');
  }

  // chapter: { title, paragraphs: [{ source, translation }] }
  return {
    correctChapter(chapter) {
      return {
        ...chapter,
        title: correctText(chapter.title),
        paragraphs: chapter.paragraphs.map((paragraph) => ({
          ...paragraph,
          translation: repairRelationWords(correctText(paragraph.translation, paragraph.source), String(paragraph.source || ''))
        }))
      };
    }
  };
}
