import { parseChineseNumber } from '../translation/numbers.js';

const SPELLED_DIGITS = '〇一二三四五六七八九';

function chineseValue(text) {
  // 一〇一 spells 101 digit by digit; 一百零一 uses place words.
  if (/^[〇一二三四五六七八九]{2,}$/.test(text)) return Number([...text].map((char) => SPELLED_DIGITS.indexOf(char)).join(''));
  return parseChineseNumber(text.replaceAll('〇', '零'));
}

// The number a Chinese chapter title gives itself: 第2491章 and 第两千四百九十一章 are both 2491.
export function titleChapterNumber(title) {
  const match = /第\s*(\d+|[零〇一二两三四五六七八九十百千万]+)\s*章/.exec(String(title ?? ''));
  if (!match) return null;
  const value = /^\d+$/.test(match[1]) ? Number(match[1]) : chineseValue(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
