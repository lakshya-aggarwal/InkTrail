import { randomUUID } from 'node:crypto';
import { NotFoundError, ValidationError } from '../domain/errors.js';
import { WINNER_ORDER } from './metadata-repository.js';

export const SHELF_STATUSES = ['reading', 'plan_to_read', 'on_hold', 'completed', 'dropped'];
const MAX_NOTE = 2_000;
const MAX_SNIPPET = 200;
const HAN = /\p{Script=Han}/u;

function requireNote(value) {
  if (typeof value !== 'string' || value.length > MAX_NOTE) throw new ValidationError(`note must be a string of at most ${MAX_NOTE} characters`);
  return value.trim();
}

export function createLibraryRepository(database, clock) {
  const novelExists = database.prepare('select 1 from novels where id = ?');
  const bestMetadata = (field) => `(select value from novel_metadata m where m.novel_id = n.id and m.field = '${field}' order by ${WINNER_ORDER} limit 1)`;
  const shelf = database.prepare(`
    select n.id, n.title, n.source_language, ${bestMetadata('author')} as author,
      (select fetched_at from novel_covers v where v.novel_id = n.id) as cover_version, e.status, e.added_at, e.last_opened_at,
      p.chapter_number as current_chapter, p.updated_at as progress_updated_at,
      (select count(*) from chapters c where c.novel_id = n.id) as chapter_count,
      (select count(*) from chapter_read_state r where r.novel_id = n.id) as read_count,
      (select json_group_array(t.name) from novel_tags nt join tags t on t.id = nt.tag_id where nt.novel_id = n.id) as tags_json
    from novels n
    join library_entries e on e.novel_id = n.id
    left join (
      select reading_progress.novel_id, coalesce(chapters.chapter_number, reading_progress.chapter_number) as chapter_number, reading_progress.updated_at
      from reading_progress left join chapters on chapters.id = reading_progress.chapter_id
    ) p on p.novel_id = n.id
    order by n.created_at, n.id
  `);
  const languages = database.prepare('select source_language, target_language from novels where id = ?');
  const updateStatus = database.prepare(`
    update library_entries set status = @status,
      finished_at = case when @status = 'completed' then coalesce(finished_at, @now) else null end
    where novel_id = @novelId
  `);

  const clearSearch = database.prepare('delete from novel_search');
  const fillSearch = database.prepare(`
    insert into novel_search (novel_id, title, title_original, author, summary, tags)
    select n.id, n.title || ' ' || coalesce(${bestMetadata('title_en')}, ''), ${bestMetadata('title_original')}, ${bestMetadata('author')},
      coalesce(${bestMetadata('summary_en')}, '') || ' ' || coalesce(${bestMetadata('summary_original')}, ''),
      (select group_concat(t.name || ' ' || coalesce((select group_concat(a.alias, ' ') from tag_aliases a where a.tag_id = t.id), ''), ' ')
        from novel_tags nt join tags t on t.id = nt.tag_id where nt.novel_id = n.id)
    from novels n
  `);
  const matchSearch = database.prepare('select novel_id from novel_search where novel_search match ? order by rank');
  const containsSearch = database.prepare(`
    select novel_id from novel_search
    where instr(coalesce(title, '') || ' ' || coalesce(title_original, '') || ' ' || coalesce(author, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(tags, ''), ?) > 0
  `);

  const bookmarkSelect = `
    select b.id, b.novel_id, n.title as novel_title, c.chapter_number, b.source_paragraph, b.snippet, b.note, b.created_at, b.updated_at,
      coalesce((select r.translated_title from translation_revisions r where r.chapter_id = c.id and r.translated_title is not null order by r.revision desc limit 1), c.title) as chapter_title
    from bookmarks b join novels n on n.id = b.novel_id join chapters c on c.id = b.chapter_id
  `;
  const allBookmarks = database.prepare(`${bookmarkSelect} order by b.created_at desc, b.id`);
  const novelBookmarks = database.prepare(`${bookmarkSelect} where b.novel_id = ? order by c.chapter_number, b.source_paragraph, b.id`);
  const bookmarkById = database.prepare(`${bookmarkSelect} where b.novel_id = ? and b.id = ?`);
  const insertBookmark = database.prepare(`
    insert into bookmarks (id, novel_id, chapter_id, source_paragraph, snippet, note, created_at, updated_at)
    values (@id, @novelId, @chapterId, @sourceParagraph, @snippet, @note, @now, @now)
  `);
  const updateNote = database.prepare('update bookmarks set note = ?, updated_at = ? where novel_id = ? and id = ?');
  const deleteBookmark = database.prepare('delete from bookmarks where novel_id = ? and id = ?');

  const toBookmark = (row) => ({
    id: row.id,
    novelId: row.novel_id,
    novelTitle: row.novel_title,
    chapterNumber: row.chapter_number,
    chapterTitle: row.chapter_title,
    sourceParagraph: row.source_paragraph,
    snippet: row.snippet,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  });

  function requireNovel(novelId) {
    if (!novelExists.get(novelId)) throw new NotFoundError('novel not found');
    return novelId;
  }

  function getBookmark(novelId, bookmarkId) {
    const row = bookmarkById.get(requireNovel(novelId), bookmarkId);
    if (!row) throw new NotFoundError('bookmark not found');
    return toBookmark(row);
  }

  // Rebuilt per search so it can never be stale. shortcut: fine for hundreds of novels; index incrementally beyond that.
  function search(query) {
    // No transaction needed: these calls are synchronous, so no other request runs between them.
    clearSearch.run();
    fillSearch.run();
    // unicode61 does not split Chinese into words, so Chinese queries match by substring.
    if (HAN.test(query)) return containsSearch.all(query).map((row) => row.novel_id);
    const terms = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    return terms.length === 0 ? [] : matchSearch.all(terms.map((term) => `"${term}"*`).join(' ')).map((row) => row.novel_id);
  }

  return {
    listShelf(query = '') {
      const rows = shelf.all();
      const text = query.trim();
      const matches = text ? search(text) : null;
      const selected = matches ? matches.map((id) => rows.find((row) => row.id === id)).filter(Boolean) : rows;
      return selected.map((row) => ({
        id: row.id,
        title: row.title,
        sourceLanguage: row.source_language,
        author: row.author,
        coverVersion: row.cover_version,
        status: row.status,
        tags: JSON.parse(row.tags_json),
        addedAt: row.added_at,
        lastOpenedAt: row.last_opened_at,
        currentChapterNumber: row.current_chapter,
        progressUpdatedAt: row.progress_updated_at,
        chapterCount: row.chapter_count,
        readChapterCount: row.read_count
      }));
    },

    getLanguage(novelId) {
      const row = languages.get(novelId);
      return { sourceLanguage: row?.source_language ?? 'zh', needsTranslation: !row || row.source_language !== row.target_language };
    },

    setStatus(novelId, status) {
      if (!SHELF_STATUSES.includes(status)) throw new ValidationError(`status must be one of ${SHELF_STATUSES.join(', ')}`);
      updateStatus.run({ novelId: requireNovel(novelId), status, now: clock().toISOString() });
      return { novelId, status };
    },

    listBookmarks(novelId) {
      return (novelId === undefined ? allBookmarks.all() : novelBookmarks.all(requireNovel(novelId))).map(toBookmark);
    },

    addBookmark({ novelId, chapterId, sourceParagraph, paragraph, note = '' }) {
      const id = randomUUID();
      const characters = Array.from(paragraph);
      const snippet = characters.length > MAX_SNIPPET ? `${characters.slice(0, MAX_SNIPPET).join('')}...` : paragraph;
      insertBookmark.run({ id, novelId, chapterId, sourceParagraph, snippet, note: requireNote(note), now: clock().toISOString() });
      return getBookmark(novelId, id);
    },

    setBookmarkNote(novelId, bookmarkId, note) {
      getBookmark(novelId, bookmarkId);
      updateNote.run(requireNote(note), clock().toISOString(), novelId, bookmarkId);
      return getBookmark(novelId, bookmarkId);
    },

    removeBookmark(novelId, bookmarkId) {
      getBookmark(novelId, bookmarkId);
      deleteBookmark.run(novelId, bookmarkId);
    }
  };
}
