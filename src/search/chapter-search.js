import { splitParagraphs } from '../corrections/served-text.js';
import { ValidationError } from '../domain/errors.js';

const PAGE = 30;
const CATCH_UP = 200;
const MAX_QUERY = 200;
const SNIPPET = 220;

export function createChapterSearch({ database, served }) {
  const expandStale = database.prepare('insert or ignore into chapter_search_queue select id from chapters where novel_id in (select novel_id from chapter_search_stale_novels)');
  const clearStale = database.prepare('delete from chapter_search_stale_novels');
  const queued = database.prepare('select chapter_id from chapter_search_queue limit ?');
  const dequeue = database.prepare('delete from chapter_search_queue where chapter_id = ?');
  const pending = database.prepare('select (select count(*) from chapter_search_queue) + (select count(*) from chapter_search_stale_novels) as count');
  const chapter = database.prepare(`
    select c.id, c.novel_id, c.chapter_number, c.title, c.original_text, n.title as novel_title,
      n.source_language = n.target_language as readable,
      exists (select 1 from translation_revisions r where r.chapter_id = c.id) as translated
    from chapters c join novels n on n.id = c.novel_id where c.id = ?
  `);
  const mapped = database.prepare('select id from chapter_search_map where chapter_id = ?');
  const map = database.prepare('insert into chapter_search_map (chapter_id, novel_id) values (?, ?)');
  const unindex = database.prepare('delete from chapter_search where rowid = ?');
  // A delete from a contentless FTS5 table leaves the connection's last insert rowid at an internal page id above 2^53,
  // and node:sqlite throws reading it back from that run() and every later one on the connection, until a row is
  // inserted. So the delete reads it as a BigInt, and a one-row write right after puts it back in range.
  unindex.setReadBigInts(true);
  database.exec('create temp table if not exists last_rowid_reset (id integer primary key)');
  const resetLastRowid = database.prepare('insert or replace into temp.last_rowid_reset (id) values (1)');
  const index = database.prepare('insert into chapter_search (rowid, title, body) values (?, ?, ?)');
  const matches = database.prepare(`
    select m.chapter_id from chapter_search join chapter_search_map m on m.id = chapter_search.rowid
    where chapter_search match @match and (@novelId is null or m.novel_id = @novelId)
    order by rank, m.id limit ${PAGE} offset @offset
  `);
  const total = database.prepare(`
    select count(*) as count from chapter_search join chapter_search_map m on m.id = chapter_search.rowid
    where chapter_search match @match and (@novelId is null or m.novel_id = @novelId)
  `);

  // The text a reader sees, or null when the chapter has nothing in English yet.
  function readable(row) {
    if (row.translated) {
      const text = served.serve({ novelId: row.novel_id, chapterId: row.id, originalText: row.original_text });
      return { title: text.translatedTitle ?? row.title, paragraphs: text.paragraphs };
    }
    return row.readable ? { title: row.title, paragraphs: splitParagraphs(row.original_text) } : null;
  }

  function indexChapter(chapterId) {
    const row = chapter.get(chapterId);
    const content = row && readable(row);
    let id = mapped.get(chapterId)?.id;
    if (id !== undefined) {
      unindex.run(id);
      resetLastRowid.run();
    }
    if (!content) return;
    id ??= map.run(chapterId, row.novel_id).lastInsertRowid;
    index.run(id, content.title, content.paragraphs.join('\n\n'));
  }

  // One small transaction; returns how many chapters it handled.
  function indexPending(limit) {
    if (pending.get().count === 0) return 0;
    database.exec('begin immediate');
    try {
      expandStale.run();
      clearStale.run();
      const rows = queued.all(limit);
      for (const { chapter_id: chapterId } of rows) {
        try {
          indexChapter(chapterId);
        } catch (error) {
          // One bad chapter must not stall the queue behind it.
          console.error(`chapter ${chapterId} could not be indexed: ${error.message}`);
        }
        dequeue.run(chapterId);
      }
      database.exec('commit');
      return rows.length;
    } catch (error) {
      database.exec('rollback');
      throw error;
    }
  }

  // Every word must appear; words inside double quotes must appear together, as written.
  function parse(query) {
    if (typeof query !== 'string' || query.length > MAX_QUERY) throw new ValidationError(`q must be at most ${MAX_QUERY} characters`);
    if (/\p{Script=Han}/u.test(query)) throw new ValidationError('chapter search covers English text only');
    const words = (text) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
    const terms = [...query.matchAll(/["“]([^"“”]*)["”]|[\p{L}\p{N}]+/gu)]
      .map((found) => found[1] === undefined ? [found[0]] : words(found[1]))
      .filter((term) => term.length > 0);
    if (terms.length === 0) throw new ValidationError('q needs at least one word');
    return { terms, match: terms.map((term) => `"${term.join(' ')}"`).join(' ') };
  }

  // A scratch index with the same tokenizer marks exactly what the real one matched; stemming cannot disagree.
  database.exec("create virtual table temp.passage using fts5(text, tokenize='porter unicode61 remove_diacritics 2')");
  const clearPassages = database.prepare('delete from temp.passage');
  const addPassage = database.prepare('insert into temp.passage (rowid, text) values (?, ?)');
  const markedPassages = database.prepare('select rowid, highlight(passage, 0, char(2), char(3)) as text from temp.passage where passage match ? order by rowid');

  function bestPassage(paragraphs, { terms }) {
    clearPassages.run();
    paragraphs.forEach((paragraph, position) => addPassage.run(position, paragraph));
    let best = { index: 0, score: 0, text: paragraphs[0] ?? '' };
    for (const { rowid, text } of markedPassages.all(terms.map((term) => `"${term.join(' ')}"`).join(' OR '))) {
      const score = new Set(text.match(/\u0002[^\u0003]*/g)?.map((found) => found.toLowerCase())).size;
      if (score > best.score) best = { index: rowid, score, text };
    }
    // Odd pieces are the matches.
    const pieces = best.text.split(/[\u0002\u0003]/);
    const length = pieces.join('').length;
    const start = Math.max(0, Math.min((pieces.length > 1 ? pieces[0].length : 0) - 60, length - SNIPPET));
    const snippet = [];
    let offset = 0;
    pieces.forEach((piece, position) => {
      const text = piece.slice(Math.max(0, start - offset), Math.max(0, start + SNIPPET - offset));
      offset += piece.length;
      if (text) snippet.push({ text, match: position % 2 === 1 });
    });
    if (start > 0) snippet.unshift({ text: '...', match: false });
    if (start + SNIPPET < length) snippet.push({ text: '...', match: false });
    return { paragraph: best.index, snippet };
  }

  return {
    indexPending,
    search({ query, novelId = null, offset = 0 }) {
      const parsed = parse(query);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new ValidationError('offset must be zero or more');
      // A few recent changes are indexed now, so a new chapter is findable at once.
      indexPending(CATCH_UP);
      const parameters = { match: parsed.match, novelId };
      // One transaction for the scratch inserts; separate commits are several times slower.
      database.exec('savepoint passages');
      let items;
      try {
        items = matches.all({ ...parameters, offset }).map(({ chapter_id: chapterId }) => {
          const row = chapter.get(chapterId);
          const content = readable(row);
          return {
            novelId: row.novel_id,
            novelTitle: row.novel_title,
            chapterNumber: row.chapter_number,
            chapterTitle: content.title,
            ...bestPassage(content.paragraphs, parsed)
          };
        });
      } finally {
        database.exec('release passages');
      }
      return { items, total: total.get(parameters).count, pending: pending.get().count };
    }
  };
}
