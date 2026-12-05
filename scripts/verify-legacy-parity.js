import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { createServeCorrector } from '../src/corrections/serve-corrections.js';

// Serves every chapter named in a legacy golden manifest from InkTrail and compares sha256(title, paragraphs).
const { values } = parseArgs({ options: { db: { type: 'string' }, manifest: { type: 'string' }, 'novel-id': { type: 'string' } } });
if (!values.db || !values.manifest || !values['novel-id']) {
  console.error('Usage: node scripts/verify-legacy-parity.js --db <inktrail.sqlite> --manifest <golden-manifest.json> --novel-id <id>');
  process.exit(2);
}
const database = new DatabaseSync(values.db, { readOnly: true });
const novelId = values['novel-id'];
const manifest = JSON.parse(await readFile(values.manifest, 'utf8'));

const corrections = database.prepare('select source_term, from_text, to_text, unless_text from corrections where novel_id = ? order by rowid').all(novelId)
  .map((row) => ({ from: row.from_text, to: row.to_text, source: row.source_term ?? undefined, unless: row.unless_text ?? undefined }));
const terms = database.prepare("select source_term, preferred_rendering, evidence from memory_entries where novel_id = ?").all(novelId)
  .map((row) => ({ row, evidence: JSON.parse(row.evidence) })).filter(({ evidence }) => evidence.origin === 'legacy-glossary')
  .sort((left, right) => left.evidence.position - right.evidence.position)
  .map(({ row }) => ({ source: row.source_term, translation: row.preferred_rendering }));
const corrector = createServeCorrector({ corrections, terms });

const find = database.prepare(`
  select chapters.id, chapters.title, chapters.original_text from chapter_sources
  join chapters on chapters.id = chapter_sources.chapter_id
  where chapter_sources.novel_id = ? and chapter_sources.normalized_url = ?
`);
const latest = database.prepare('select translated_text, translated_title, meta_json from translation_revisions where chapter_id = ? order by revision desc limit 1');

let matched = 0;
const mismatches = [];
const missing = [];
for (const entry of manifest.chapters) {
  const chapter = find.get(novelId, entry.url);
  const revision = chapter && latest.get(chapter.id);
  if (!revision) { missing.push(entry.url); continue; }
  const meta = JSON.parse(revision.meta_json);
  const translations = meta.translationParagraphs ?? revision.translated_text.split('\n\n');
  const sources = meta.sourceParagraphs ?? chapter.original_text.split('\n\n');
  const served = corrector.correctChapter({
    title: revision.translated_title ?? '',
    paragraphs: translations.map((translation, index) => ({ source: sources[index] ?? '', translation }))
  });
  const title = served.title || chapter.title;
  const hash = createHash('sha256').update(JSON.stringify([title, served.paragraphs.map((paragraph) => paragraph.translation)])).digest('hex');
  if (hash === entry.h) matched += 1;
  else mismatches.push({ url: entry.url, number: entry.n });
}
console.log(JSON.stringify({ expected: manifest.chapters.length, matched, mismatched: mismatches.length, missing: missing.length, mismatchExamples: mismatches.slice(0, 5), missingExamples: missing.slice(0, 3) }, null, 2));
process.exitCode = matched === manifest.chapters.length ? 0 : 1;
