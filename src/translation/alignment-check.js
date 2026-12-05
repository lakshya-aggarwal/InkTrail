// Detects English that no longer lines up with its Chinese: paragraphs merged, dropped, or the whole run moved by one.
// Ported from the legacy reader's repair-cache.js, where it was calibrated on 1,759 qwen3.6 chapters (5 flagged) against
// the old 72b ones (12% flagged); the samples read by hand were real shifts.
const SHORT_RATIO = 0.8;
const LONG_RATIO = 10;
const SHIFT_WINDOW = 3;
const SHIFT_FLOOR = 0.6;
const SHIFT_GAIN = 0.5;

// Index of the first paragraph of a stretch whose English fits the neighbouring Chinese far better than its own, or -1.
export function shiftedStretch(source, translated) {
  const chinese = source.map((text) => text.length);
  const english = translated.map((text) => text.length);
  const fit = (i, j) => Math.log((english[i] + 8) / (chinese[j] + 3));
  const typical = source.map((_, i) => fit(i, i)).sort((a, b) => a - b)[Math.floor(source.length / 2)] || 0;
  const error = (from, offset) => {
    let sum = 0;
    for (let i = from; i < from + SHIFT_WINDOW; i += 1) sum += Math.abs(fit(i, i + offset) - typical);
    return sum / SHIFT_WINDOW;
  };
  for (let from = 1; from + SHIFT_WINDOW < source.length; from += 1) {
    const own = error(from, 0);
    if (own > SHIFT_FLOOR && Math.min(error(from, -1), error(from, 1)) < SHIFT_GAIN * own) return from;
  }
  return -1;
}

// Returns a finding detail string, or null when the chapter lines up. Needs one translated paragraph per source segment.
export function alignmentProblem(source, translated) {
  if (source.length === 0 || source.length !== translated.length) return null;
  let short = 0;
  let long = 0;
  source.forEach((chinese, index) => {
    if (chinese.length < 10 || !translated[index].trim()) return;
    const ratio = translated[index].length / chinese.length;
    if (ratio < SHORT_RATIO) short += 1;
    else if (ratio > LONG_RATIO) long += 1;
  });
  const shifted = shiftedStretch(source, translated);
  if (shifted !== -1) return `English shifted by one paragraph from paragraph ${shifted + 1}`;
  if (short >= 2 && long >= 2) return `${short} paragraphs far shorter and ${long} far longer than the Chinese`;
  return null;
}
