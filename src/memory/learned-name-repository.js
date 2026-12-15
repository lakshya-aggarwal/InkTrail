// Name learning storage: the queue of revisions to read (migration 028) and learned_names (migration 021), which keeps the
// legacy reader's shape so names imported from it and names learned here are one list. A row is one rendering of a name,
// with the chapters it was seen in as "Chapter N: Title" references.
const CHAPTER_REFERENCE = /^Chapter (\d+)\b/;

export function createLearnedNameRepository(database, clock) {
  const enqueue = database.prepare('insert or ignore into name_learning_queue (translation_revision_id, novel_id, queued_at) values (?, ?, ?)');
  const newestQueued = database.prepare(`
    select q.translation_revision_id, q.novel_id, r.chapter_id, r.translated_title, c.chapter_number, c.original_text
    from name_learning_queue q
    join translation_revisions r on r.id = q.translation_revision_id
    join chapters c on c.id = r.chapter_id
    order by q.queued_at desc, q.rowid desc
    limit 1
  `);
  const dequeue = database.prepare('delete from name_learning_queue where translation_revision_id = ?');
  const queuedForNovel = database.prepare('select count(*) as count from name_learning_queue where novel_id = ?');
  const row = database.prepare('select chapters_json from learned_names where novel_id = ? and source = ? and translation = ?');
  // A name is decided once any of its renderings is approved or rejected; a new rendering of it takes that decision.
  const decision = database.prepare("select status from learned_names where novel_id = ? and source = ? and status <> 'pending' limit 1");
  const upsert = database.prepare(`
    insert into learned_names (novel_id, source, translation, type, gender, suggested, chapters_json, status, first_seen, last_seen)
    values (@novelId, @source, @translation, @type, @gender, @suggested, @chaptersJson, @status, @now, @now)
    on conflict (novel_id, source, translation) do update set
      type = excluded.type, gender = excluded.gender, suggested = excluded.suggested, chapters_json = excluded.chapters_json, last_seen = excluded.last_seen
  `);
  const undecided = database.prepare(`
    select l.source, l.translation, l.type, l.gender, l.suggested, l.chapters_json
    from learned_names l
    where l.novel_id = ?
      and not exists (select 1 from learned_names d where d.novel_id = l.novel_id and d.source = l.source and d.status <> 'pending')
      and not exists (select 1 from memory_entries m where m.novel_id = l.novel_id and m.source_term = l.source)
  `);
  const decide = database.prepare('update learned_names set status = ? where novel_id = ? and source = ?');
  const decided = database.prepare("select distinct source from learned_names where novel_id = ? and status <> 'pending'");

  const chapterNumbers = (chaptersJson) => {
    let references = [];
    try { references = JSON.parse(chaptersJson); } catch { /* an unreadable list counts as no chapters */ }
    return new Set(references.map((reference) => CHAPTER_REFERENCE.exec(String(reference))?.[1]).filter(Boolean).map(Number));
  };
  // Values ordered by how many chapters gave them, most first, as the legacy names.js weighed them; blanks are not counted.
  const tally = (rows, pick) => {
    const counts = new Map();
    for (const item of rows) if (item.row[pick]) counts.set(item.row[pick], (counts.get(item.row[pick]) ?? 0) + item.chapters.size);
    return [...counts.entries()].sort((left, right) => right[1] - left[1]);
  };

  return {
    queueRevision(novelId, revisionId) {
      enqueue.run(revisionId, novelId, clock().toISOString());
    },

    newestQueued() {
      const queued = newestQueued.get();
      return queued ? {
        revisionId: queued.translation_revision_id,
        novelId: queued.novel_id,
        chapterId: queued.chapter_id,
        chapterNumber: queued.chapter_number,
        translatedTitle: queued.translated_title,
        originalText: queued.original_text
      } : null;
    },

    queuedCount(novelId) {
      return queuedForNovel.get(novelId).count;
    },

    // Adds this chapter to each name's rendering, and takes its revision off the queue. A chapter is known by the number in
    // its English title ("Chapter 5207: Why??", the author's numbering, as in the legacy rows), or by its reader number
    // when it has no English title; a chapter already listed is not listed twice, so a retranslation does not count again.
    recordChapter({ novelId, chapterNumber, translatedTitle, revisionId, names }) {
      const now = clock().toISOString();
      const title = typeof translatedTitle === 'string' ? translatedTitle.trim() : '';
      let reference = title || `Chapter ${chapterNumber}`;
      if (title && !CHAPTER_REFERENCE.test(title)) reference = `Chapter ${chapterNumber}: ${title}`;
      const referenceNumber = Number(CHAPTER_REFERENCE.exec(reference)[1]);
      for (const name of names) {
        const existing = row.get(novelId, name.sourceTerm, name.used);
        const references = existing ? JSON.parse(existing.chapters_json) : [];
        if (!chapterNumbers(JSON.stringify(references)).has(referenceNumber)) references.push(reference);
        upsert.run({
          novelId,
          source: name.sourceTerm,
          translation: name.used,
          type: name.type,
          gender: name.gender,
          suggested: name.suggested,
          chaptersJson: JSON.stringify(references),
          status: decision.get(novelId, name.sourceTerm)?.status ?? 'pending',
          now
        });
      }
      dequeue.run(revisionId);
    },

    // Undecided names the novel's memory does not have yet, with the evidence for each, most chapters first.
    listUndecided(novelId) {
      const groups = new Map();
      for (const found of undecided.all(novelId)) {
        if (!groups.has(found.source)) groups.set(found.source, []);
        groups.get(found.source).push({ row: found, chapters: chapterNumbers(found.chapters_json) });
      }
      return [...groups.entries()].map(([sourceTerm, rows]) => {
        const chapters = [...new Set(rows.flatMap((item) => [...item.chapters]))].sort((left, right) => left - right);
        return {
          sourceTerm,
          chapterNumbers: chapters,
          suggestions: tally(rows, 'suggested'),
          renderings: tally(rows, 'translation'),
          types: tally(rows, 'type'),
          genders: tally(rows, 'gender')
        };
      }).sort((left, right) => right.chapterNumbers.length - left.chapterNumbers.length || (left.sourceTerm < right.sourceTerm ? -1 : 1));
    },

    decidedTerms(novelId) {
      return decided.all(novelId).map((found) => found.source);
    },

    decide(novelId, sourceTerm, status) {
      decide.run(status, novelId, sourceTerm);
    }
  };
}
