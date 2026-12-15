import { DatabaseSync } from 'node:sqlite';
import { validateNovelContext } from '../context/novel-context-service.js';

// Copies the legacy reader's novel context (context_snapshots in webnovels.sqlite, keyed by Kujiang chapter URL) onto
// the novel's chapters. Each chapter keeps its own small context; the character memory is kept once, from the
// furthest chapter. Contexts a chapter already has are left alone, so running it twice changes nothing.
export function importLegacyNovelContext({ database, legacyDatabasePath, novelId }) {
  const legacy = new DatabaseSync(legacyDatabasePath, { readOnly: true });
  const chapterByUrl = database.prepare('select id, chapter_number from chapters where novel_id = ? and source_url = ?');
  // The legacy translation is the chapter's first revision; a later one is InkTrail's, which makes the context stale.
  const firstRevision = database.prepare('select id from translation_revisions where chapter_id = ? order by revision limit 1');
  const insert = database.prepare(`
    insert into chapter_contexts (chapter_id, translation_revision_id, context_json, prior_chapter_number, generator, created_at)
    values (?, ?, ?, ?, ?, ?) on conflict (chapter_id) do nothing
  `);
  const memoryRow = database.prepare('select chapter_number from novel_context_memory where novel_id = ?');
  const saveMemory = database.prepare(`
    insert into novel_context_memory (novel_id, chapter_number, memory_json, updated_at) values (?, ?, ?, ?)
    on conflict (novel_id) do update set chapter_number = excluded.chapter_number, memory_json = excluded.memory_json, updated_at = excluded.updated_at
  `);
  try {
    const found = [];
    let furthest = null;
    let unmatched = 0;
    for (const { chapter_key: key, snapshot } of legacy.prepare('select chapter_key, snapshot from context_snapshots').iterate()) {
      const chapter = chapterByUrl.get(novelId, key);
      if (!chapter) {
        unmatched += 1;
        continue;
      }
      const parsed = JSON.parse(snapshot);
      const entry = { chapter, context: validateNovelContext(parsed.context), generator: String(parsed.generator ?? 'legacy'), createdAt: String(parsed.generatedAt) };
      found.push(entry);
      if (!furthest || chapter.chapter_number > furthest.number) furthest = { number: chapter.chapter_number, memory: parsed.characterMemory, createdAt: entry.createdAt };
    }
    found.sort((a, b) => a.chapter.chapter_number - b.chapter.chapter_number);

    let imported = 0;
    database.exec('begin immediate');
    try {
      found.forEach(({ chapter, context, generator, createdAt }, index) => {
        const prior = index > 0 ? found[index - 1].chapter.chapter_number : null;
        imported += Number(insert.run(chapter.id, firstRevision.get(chapter.id)?.id ?? null, JSON.stringify(context), prior, generator, createdAt).changes);
      });
      const current = memoryRow.get(novelId);
      if (furthest && Array.isArray(furthest.memory) && (!current || current.chapter_number < furthest.number)) {
        saveMemory.run(novelId, furthest.number, JSON.stringify(validateNovelContext({ characters: furthest.memory, location: '' }).characters), furthest.createdAt);
      }
      database.exec('commit');
    } catch (error) {
      database.exec('rollback');
      throw error;
    }
    return { snapshots: found.length + unmatched, unmatched, imported, alreadyPresent: found.length - imported, memoryChapter: furthest?.number ?? null };
  } finally {
    legacy.close();
  }
}
