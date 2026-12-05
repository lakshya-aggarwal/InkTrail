export const DEFAULT_CHUNK_SEGMENTS = 40;
export const CARRYOVER_SEGMENTS = 3;

export function splitSegments(originalChinese) {
  return originalChinese.split(/\n\s*\n/).map((segment) => segment.trim()).filter(Boolean);
}

// Even parts no larger than `size`: 41 segments become 21 + 20, not 40 + 1, so no part is starved of context.
export function chunkSegments(segments, size = DEFAULT_CHUNK_SEGMENTS) {
  const parts = Math.max(1, Math.ceil(segments.length / size));
  const each = Math.ceil(segments.length / parts);
  const chunks = [];
  for (let start = 0; start < segments.length; start += each) chunks.push(segments.slice(start, start + each));
  return chunks;
}

// Only glossary entries whose source term occurs in the text, so a long glossary never crowds the prompt.
export function memoryPresentIn(memory, text) {
  return memory.filter((entry) => text.includes(entry.sourceTerm));
}

export function readTranslationProfile(database, novelId) {
  const row = database.prepare('select translation_profile_json from novels where id = ?').get(novelId);
  return row ? JSON.parse(row.translation_profile_json) : {};
}
