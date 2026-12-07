import { createHash } from 'node:crypto';
import { ConflictError, ValidationError } from '../domain/errors.js';
import { readEpub } from '../epub/epub-reader.js';

const LIST_LIMIT = 50;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const textKey = (text) => sha256(text.replace(/\s+/g, ' ').trim().toLowerCase());
// "Title (1280 to 1446)" is a volume of "Title".
const baseTitle = (title) => title.replace(/\s*\([^()]*\d[^()]*\)\s*$/, '').trim() || title.trim();
const listed = (items) => ({ count: items.length, items: items.slice(0, LIST_LIMIT) });

export function createEpubImportService({ database, repositories, clock }) {
  const imported = database.prepare('select i.novel_id as id, n.title from epub_imports i join novels n on n.id = i.novel_id where i.file_sha256 = ?');
  const books = database.prepare("select id, title from novels where kind = 'epub' order by title, id");
  const chapters = database.prepare('select chapter_number as number, original_text as text from chapters where novel_id = ?');
  const markBook = database.prepare("update novels set kind = 'epub', source_language = ?, target_language = ? where id = ?");
  const record = database.prepare('insert into epub_imports (file_sha256, novel_id, file_name, imported_at) values (?, ?, ?, ?)');

  // Decides what an import would do. Existing chapters are never overwritten.
  function plan(buffer, novelId) {
    const book = readEpub(buffer);
    if (book.language !== 'en') throw new ValidationError('only English EPUB files can be imported');
    const fileSha256 = sha256(buffer);
    const candidates = books.all().map((row) => ({ id: row.id, title: row.title }));
    const title = baseTitle(book.title);
    let target = null;
    if (novelId === null) target = candidates.find((novel) => novel.title.toLowerCase() === title.toLowerCase()) ?? null;
    else if (novelId !== 'new') {
      target = candidates.find((novel) => novel.id === novelId);
      if (!target) throw new ValidationError('chapters can only be added to a novel that came from an EPUB');
    }

    const existing = target ? chapters.all(target.id) : [];
    const byNumber = new Map(existing.map((chapter) => [chapter.number, textKey(chapter.text)]));
    const byText = new Map(existing.map((chapter) => [textKey(chapter.text), chapter.number]));
    const fresh = [];
    const identical = [];
    const conflicts = [];
    for (const chapter of book.chapters) {
      const key = textKey(chapter.text);
      const entry = { chapterNumber: chapter.number, title: chapter.title };
      if (byNumber.get(chapter.number) === key) identical.push(entry);
      else if (byNumber.has(chapter.number)) conflicts.push({ ...entry, reason: 'a different chapter already has this number' });
      else if (byText.has(key)) conflicts.push({ ...entry, reason: `same text as chapter ${byText.get(key)}` });
      else {
        fresh.push(chapter);
        byNumber.set(chapter.number, key);
        byText.set(key, chapter.number);
      }
    }
    const numbers = book.chapters.map((chapter) => chapter.number);
    return {
      book,
      fresh,
      preview: {
        fileSha256,
        title,
        author: book.author,
        alreadyImported: imported.get(fileSha256) ?? null,
        targetNovelId: target?.id ?? null,
        candidates,
        chapterCount: book.chapters.length,
        firstChapterNumber: numbers.reduce((low, number) => Math.min(low, number)),
        lastChapterNumber: numbers.reduce((high, number) => Math.max(high, number)),
        newCount: fresh.length,
        identicalCount: identical.length,
        conflicts: listed(conflicts),
        skippedPages: listed(book.skippedPages)
      }
    };
  }

  function addDetails(novelId, book, fileSha256) {
    repositories.metadata.saveFetched(novelId, 'epub-opf', {
      fields: { author: book.author.slice(0, 500), summary_en: book.summary.slice(0, 8_000) },
      tags: [...new Set(book.subjects.map((subject) => subject.trim()).filter((subject) => subject && subject.length <= 60))].slice(0, 40)
    }, { createTags: true });
    if (book.cover && !repositories.metadata.coverSourceUrl(novelId)) repositories.metadata.saveCover(novelId, { ...book.cover, sourceUrl: `epub:${fileSha256}` });
  }

  return {
    preview: (buffer, novelId = null) => plan(buffer, novelId).preview,

    import(buffer, { novelId = null, title = null, fileName = 'book.epub' } = {}) {
      if (title !== null && (!title.trim() || title.length > 500)) throw new ValidationError('title must be 1 to 500 characters');
      const { book, fresh, preview } = plan(buffer, novelId);
      if (preview.alreadyImported) return { novelId: preview.alreadyImported.id, importedCount: 0, alreadyImported: true };
      if (!preview.targetNovelId && fresh.length === 0) throw new ConflictError('there is nothing new to import');
      let id = preview.targetNovelId;
      database.exec('begin immediate');
      try {
        if (!id) {
          id = repositories.novels.createNovel({ title: title ?? preview.title }).id;
          markBook.run(book.language, book.language, id);
        }
        for (const chapter of fresh) repositories.chapters.recordChapter({ novelId: id, chapterNumber: chapter.number, title: chapter.title, originalText: chapter.text });
        database.exec('commit');
      } catch (error) {
        database.exec('rollback');
        throw error;
      }
      addDetails(id, book, preview.fileSha256);
      // Recorded last: if anything above stopped part way, importing the file again finishes the job.
      record.run(preview.fileSha256, id, fileName.slice(0, 255), clock().toISOString());
      return { novelId: id, importedCount: fresh.length, alreadyImported: false };
    }
  };
}
