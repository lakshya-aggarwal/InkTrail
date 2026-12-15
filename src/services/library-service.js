import { splitParagraphs } from '../corrections/served-text.js';
import { ValidationError } from '../domain/errors.js';
import { MAX_WARNINGS, checkConsistency } from '../translation/consistency-check.js';

export function createLibraryService(repositories, sourceImportService) {
  function withReadingProgress(novel) {
    return {
      ...novel,
      firstChapterNumber: repositories.chapters.firstChapterNumber(novel.id),
      readingProgress: repositories.progress.getReadingProgress(novel.id)
    };
  }

  function getReaderChapter(novelId, chapterNumber) {
    const chapter = readChapter(novelId, chapterNumber);
    return { ...chapter, warnings: warningsFor(novelId, chapter), ...repositories.library?.getLanguage(novelId) };
  }

  // Checks on the text as served, then what the translator flagged when it saved this revision. Chinese left in a
  // paragraph is re-checked on the served text, so the saved leak finding would only repeat it.
  function warningsFor(novelId, chapter) {
    if (!chapter.sourceParagraphs) return [];
    const terms = repositories.memory?.listVerifiedMemoryEntries(novelId) ?? [];
    const saved = (repositories.findings?.listQualityFindings({ novelId, translationRevisionId: chapter.translationRevisionId }) ?? [])
      .filter(({ kind }) => kind !== 'chinese_leakage')
      .map(({ details }) => `${details[0].toUpperCase()}${details.slice(1)}.`);
    return [...checkConsistency({ paragraphs: chapter.paragraphs, sourceParagraphs: chapter.sourceParagraphs, terms }), ...saved].slice(0, MAX_WARNINGS);
  }

  function readChapter(novelId, chapterNumber) {
    const chapter = repositories.chapters.getReaderChapter(novelId, Number(chapterNumber));
    if (!chapter.translationRevisionId || !repositories.served) {
      return { ...chapter, paragraphs: splitParagraphs(chapter.translatedText ?? chapter.originalText) };
    }
    const served = repositories.served.serve({ novelId, chapterId: chapter.id, originalText: chapter.originalText, revisionId: chapter.translationRevisionId });
    return {
      ...chapter,
      translatedText: served.translatedText,
      paragraphs: served.paragraphs,
      sourceParagraphs: served.sourceParagraphs,
      ...(served.translatedTitle ? { translatedTitle: served.translatedTitle } : {})
    };
  }

  function requireParagraph(chapter, index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= chapter.paragraphs.length) {
      throw new ValidationError('sourceParagraph is outside this chapter');
    }
    return chapter.paragraphs[index];
  }

  return {
    createNovel(input) {
      return repositories.novels.createNovel(input);
    },

    listNovels() {
      return repositories.novels.listNovels().map(withReadingProgress);
    },

    getNovel(novelId) {
      return withReadingProgress(repositories.novels.getNovel(novelId));
    },

    recordChapter(novelId, input) {
      return repositories.chapters.recordChapter({ ...input, novelId });
    },

    getReaderChapter,

    listShelf(query) {
      return repositories.library.listShelf(query).map((entry) => {
        if (!entry.currentChapterNumber) return { ...entry, currentChapterTitle: null };
        const chapter = getReaderChapter(entry.id, entry.currentChapterNumber);
        return { ...entry, currentChapterTitle: chapter.translatedTitle ?? chapter.title };
      });
    },

    setShelfStatus(novelId, input) {
      return repositories.library.setStatus(novelId, input.status);
    },

    setReadingProgress(novelId, input) {
      if (Number.isSafeInteger(input?.sourceParagraph)) requireParagraph(getReaderChapter(novelId, input.chapterNumber), input.sourceParagraph);
      return repositories.progress.setReadingProgress({ ...input, novelId });
    },

    listBookmarks(novelId) {
      return repositories.library.listBookmarks(novelId);
    },

    addBookmark(novelId, { chapterNumber, sourceParagraph, note }) {
      const chapter = getReaderChapter(novelId, chapterNumber);
      const paragraph = requireParagraph(chapter, sourceParagraph);
      return repositories.library.addBookmark({ novelId, chapterId: chapter.id, sourceParagraph, paragraph, note });
    },

    setBookmarkNote(novelId, bookmarkId, input) {
      return repositories.library.setBookmarkNote(novelId, bookmarkId, input.note);
    },

    removeBookmark(novelId, bookmarkId) {
      repositories.library.removeBookmark(novelId, bookmarkId);
    },

    async importSourceChapter(novelId, input) {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        return sourceImportService.importChapter(input);
      }
      const { created, ...sourceChapter } = await sourceImportService.importChapter({ ...input, novelId });
      return { created, sourceChapter };
    }
  };
}
