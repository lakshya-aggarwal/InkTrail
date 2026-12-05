export function createLibraryService(repositories, sourceImportService) {
  function withReadingProgress(novel) {
    return {
      ...novel,
      readingProgress: repositories.progress.getReadingProgress(novel.id)
    };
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

    getReaderChapter(novelId, chapterNumber) {
      const chapter = repositories.chapters.getReaderChapter(novelId, Number(chapterNumber));
      if (!chapter.translationRevisionId || !repositories.served) return chapter;
      const served = repositories.served.serve({ novelId, chapterId: chapter.id, originalText: chapter.originalText, revisionId: chapter.translationRevisionId });
      return {
        ...chapter,
        translatedText: served.translatedText,
        ...(served.translatedTitle ? { translatedTitle: served.translatedTitle } : {})
      };
    },

    setReadingProgress(novelId, input) {
      return repositories.progress.setReadingProgress({ ...input, novelId });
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
