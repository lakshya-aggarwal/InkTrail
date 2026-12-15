import { ConflictError } from '../domain/errors.js';

// Links between the reader's novels and an English reading site's book and chapters, plus the lookups the link
// service needs to place a chapter by its source URL or by the number its title gives.
export function createWebLinkRepository(database, clock) {
  const novelForBook = database.prepare('select novel_id from novel_web_links where site = ? and book_url = ?');
  const insertBook = database.prepare('insert into novel_web_links (site, book_url, novel_id, created_at) values (?, ?, ?, ?) on conflict do nothing');
  const anchors = database.prepare(`
    select links.web_chapter_number, chapters.chapter_number
    from novel_web_chapter_links as links
    join chapters on chapters.id = links.chapter_id
    where links.novel_id = ? and links.site = ?
  `);
  const upsertAnchor = database.prepare(`
    insert into novel_web_chapter_links (novel_id, site, web_chapter_number, chapter_id, created_at) values (?, ?, ?, ?, ?)
    on conflict (novel_id, site, web_chapter_number) do update set chapter_id = excluded.chapter_id
  `);
  const chapterBySource = database.prepare(`
    select chapters.chapter_number
    from chapter_sources
    join chapters on chapters.id = chapter_sources.chapter_id
    where chapter_sources.novel_id = ? and chapter_sources.normalized_url = ?
  `);
  const chaptersInRange = database.prepare('select id, chapter_number, title from chapters where novel_id = ? and chapter_number between ? and ? order by chapter_number');
  const chapterRow = database.prepare('select id from chapters where novel_id = ? and chapter_number = ?');
  const latestCatalog = database.prepare('select id, canonical_book_url, site from source_catalogs where novel_id = ? order by created_at desc, rowid desc limit 1');
  const entryUrls = database.prepare('select normalized_url from source_catalog_entries where catalog_id = ?');
  const entriesAfterChapter = database.prepare(`
    select next.ordinal, next.source_url, next.normalized_url, next.source_title
    from chapters
    join chapter_sources on chapter_sources.chapter_id = chapters.id
    join source_catalog_entries as current on current.catalog_id = ? and current.normalized_url = chapter_sources.normalized_url
    join source_catalog_entries as next on next.catalog_id = current.catalog_id and next.ordinal > current.ordinal and next.ordinal <= current.ordinal + ?
    where chapters.novel_id = ? and chapters.chapter_number = ?
    order by next.ordinal
  `);
  const entriesInRange = database.prepare('select ordinal, source_url, normalized_url, source_title from source_catalog_entries where catalog_id = ? and ordinal between ? and ? order by ordinal');

  return {
    findNovelForBook(site, bookUrl) {
      return novelForBook.get(site, bookUrl)?.novel_id ?? null;
    },

    linkBook({ site, bookUrl, novelId }) {
      insertBook.run(site, bookUrl, novelId, clock().toISOString());
      const owner = novelForBook.get(site, bookUrl).novel_id;
      if (owner !== novelId) throw new ConflictError('this English book is already linked to another novel');
    },

    listAnchors(novelId, site) {
      return anchors.all(novelId, site).map((row) => ({ webChapterNumber: row.web_chapter_number, chapterNumber: row.chapter_number }));
    },

    linkChapter({ novelId, site, webChapterNumber, chapterNumber }) {
      const chapter = chapterRow.get(novelId, chapterNumber);
      if (chapter) upsertAnchor.run(novelId, site, webChapterNumber, chapter.id, clock().toISOString());
    },

    chapterNumberForSource(novelId, normalizedUrl) {
      return chapterBySource.get(novelId, normalizedUrl)?.chapter_number ?? null;
    },

    listChapters(novelId, from, to) {
      return chaptersInRange.all(novelId, from, to).map((row) => ({ chapterNumber: row.chapter_number, title: row.title }));
    },

    latestCatalog(novelId) {
      const row = latestCatalog.get(novelId);
      return row ? { id: row.id, canonicalBookUrl: row.canonical_book_url, site: row.site } : null;
    },

    // The catalog entries that follow the one a reader chapter was imported from.
    catalogEntriesAfterChapter(catalogId, novelId, chapterNumber, count) {
      return entriesAfterChapter.all(catalogId, count, novelId, chapterNumber).map((row) => ({ ordinal: row.ordinal, sourceUrl: row.source_url, normalizedUrl: row.normalized_url, sourceTitle: row.source_title }));
    },

    catalogEntryUrls(catalogId) {
      return new Set(entryUrls.all(catalogId).map((row) => row.normalized_url));
    },

    listCatalogEntries(catalogId, from, to) {
      return entriesInRange.all(catalogId, from, to).map((row) => ({ ordinal: row.ordinal, sourceUrl: row.source_url, normalizedUrl: row.normalized_url, sourceTitle: row.source_title }));
    }
  };
}
