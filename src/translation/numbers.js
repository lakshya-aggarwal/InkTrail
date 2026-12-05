// Chinese 万/亿 numbers are the most common thing a model gets wrong (九万 as 900,000, 十万八千 as 18,000). The prompt
// gets digits instead, and afterwards any paragraph whose English states a different large quantity is repaired.
// Ported from the legacy reader; the model only answers, and a fix is accepted only if nothing but numbers changed.
const DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000 };
const WORD_VALUES = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
};
const SCALES = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };
// Digit-led numbers with 万/亿. The lookbehind skips approximate ones: 数十亿 is "several billion", not 十亿.
const EXACT_NUMBER = /(?<![数几余多近约上成许])[一二两三四五六七八九十][零一二两三四五六七八九十百千]*[万亿][零一二两三四五六七八九十百千万亿]*/g;
const NUMBERISH = new RegExp(`\\d[\\d,]*(?:\\.\\d+)?|\\b(?:${[...Object.keys(WORD_VALUES), 'hundred', ...Object.keys(SCALES), 'and', 'a', 'an'].join('|')})\\b|-`, 'gi');

export function parseChineseNumber(text) {
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of text) {
    if (char in DIGITS) digit = DIGITS[char];
    else if (char in UNITS) { section += (digit || 1) * UNITS[char]; digit = 0; }
    else if (char === '万') { total += (section + digit) * 1e4; section = 0; digit = 0; }
    else if (char === '亿') { total = (total + section + digit) * 1e8; section = 0; digit = 0; }
  }
  return total + section + digit;
}

// 十万火急 is an idiom, not 100,000.
export function normalizeChineseNumbers(text) {
  return String(text).replace(EXACT_NUMBER, (match, offset, whole) => (whole.startsWith('十万火急', offset) ? match : parseChineseNumber(match).toLocaleString('en-US')));
}

// Every quantity an English paragraph states, as numbers: "108,000", "1.5 million", "one hundred and eight thousand".
export function englishQuantities(text) {
  const values = new Set();
  for (const [, digits, scale] of String(text).matchAll(/(\d[\d,]*(?:\.\d+)?)(?:\s+(thousand|million|billion|trillion)\b)?/gi)) {
    const base = Number(digits.replace(/,/g, ''));
    if (Number.isFinite(base)) values.add(base * (scale ? SCALES[scale.toLowerCase()] : 1));
  }
  const words = String(text).toLowerCase().replace(/-/g, ' ').match(/[a-z]+|[^a-z\s]/g) ?? [];
  let total = 0;
  let current = 0;
  let inRun = false;
  const finish = () => {
    if (inRun) values.add(total + current);
    total = 0; current = 0; inRun = false;
  };
  words.forEach((word, at) => {
    const next = words[at + 1];
    if (word in WORD_VALUES) { current += WORD_VALUES[word]; inRun = true; }
    else if (word === 'hundred') { current = (current || 1) * 100; inRun = true; }
    else if (word in SCALES) { total += (current || 1) * SCALES[word]; current = 0; inRun = true; }
    else if ((word === 'a' || word === 'an') && (next === 'hundred' || next in SCALES)) { /* "a hundred thousand": the article counts as one */ }
    else if (word === 'and' && inRun && (next in WORD_VALUES || next === 'hundred')) { /* "one hundred and eight": the run continues */ }
    else finish();
  });
  finish();
  return values;
}

// The Chinese numbers whose value the English does not state, when it states some large quantity at all.
export function misreadNumbers(source, english) {
  const wanted = [...source.matchAll(EXACT_NUMBER)]
    .filter((match) => !source.startsWith('十万火急', match.index))
    .map((match) => ({ chinese: match[0], value: parseChineseNumber(match[0]) }));
  if (wanted.length === 0) return [];
  const stated = englishQuantities(english);
  if (![...stated].some((value) => value >= 1000)) return [];
  return wanted.filter(({ value }) => !stated.has(value));
}

const withoutQuantities = (text) => String(text).replace(NUMBERISH, ' ').replace(/\s+/g, ' ').trim();

// True when `after` differs from `before` only in number words or digits, and now states every wanted value.
export function onlyQuantitiesChanged(before, after, wanted) {
  if (after === before || withoutQuantities(before) !== withoutQuantities(after)) return false;
  const stated = englishQuantities(after);
  return wanted.every((value) => stated.has(value));
}

const BATCH = 10;

// fixNumbers([{ id, chinese, english, numbers }]) resolves to Map id -> English paragraph. Never throws.
export async function repairNumbers({ sourceSegments, paragraphs, fixNumbers }) {
  const items = [];
  paragraphs.forEach((english, index) => {
    const wrong = misreadNumbers(sourceSegments[index] ?? '', english);
    if (wrong.length > 0) {
      items.push({ id: `n${index}`, index, wanted: wrong.map((number) => number.value), numbers: wrong.map((number) => ({ chinese: number.chinese, figure: number.value.toLocaleString('en-US') })), chinese: sourceSegments[index], english });
    }
  });
  if (items.length === 0) return { paragraphs, repaired: false };

  const result = [...paragraphs];
  try {
    for (let start = 0; start < items.length; start += BATCH) {
      const batch = items.slice(start, start + BATCH);
      const fixes = await fixNumbers(batch.map(({ id, chinese, english, numbers }) => ({ id, chinese, english, numbers })));
      for (const item of batch) {
        const fix = fixes.get(item.id);
        if (typeof fix === 'string' && onlyQuantitiesChanged(item.english, fix, item.wanted)) result[item.index] = fix;
      }
    }
  } catch {
    // The paragraphs fixed so far stand; the rest keep their original numbers.
  }
  return { paragraphs: result, repaired: result.some((paragraph, index) => paragraph !== paragraphs[index]) };
}
