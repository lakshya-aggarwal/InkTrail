import { NotFoundError } from '../domain/errors.js';

const POLL_MS = 2_000;
// A timeout or an unreachable Ollama is tried this many times, this far apart, before the reader is asked to retry.
const MAX_ATTEMPTS = 3;
const RETRY_MS = 15_000;

// Translates the chapter being read, then the next few, as the legacy reader did. Each novel has one reading window:
// opening another chapter replaces it, so read-ahead follows the reader and stale work is dropped. One worker sends
// Ollama a chapter at a time, always for the novel opened most recently. A chapter a durable job is translating right
// now is waited for rather than translated twice.
export function createReadingTranslator({ repositories, translationService, linkService, readAhead = 2, retryMs = RETRY_MS, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const windows = new Map();
  let requests = 0;
  let worker = null;

  // The chapter's state for reading: missing, done (has English), unsourced (no Chinese source to translate from),
  // busy in a job, or open.
  function chapterState(novelId, chapterNumber) {
    let chapter;
    try {
      chapter = repositories.chapters.getReaderChapter(novelId, chapterNumber);
    } catch (error) {
      if (error instanceof NotFoundError) return 'missing';
      throw error;
    }
    if (chapter.translationRevisionId) return 'done';
    try {
      repositories.chapters.getSourcedChapter(novelId, chapterNumber);
    } catch (error) {
      if (error instanceof NotFoundError) return 'unsourced';
      throw error;
    }
    const inJob = repositories.jobs.listJobs(novelId).some((job) => job.type === 'translate_chapters' && job.state === 'running' && job.currentChapterId === chapter.id);
    return inJob ? 'busy' : 'open';
  }

  function fail(window, chapterNumber, message, retryable) {
    window.error = { chapterNumber, message, retryable };
    window.retrying = null;
    window.pending = [];
    window.current = null;
  }

  // Works one step on a window; a window replaced while a step is in flight is left alone afterwards.
  async function step(novelId, window) {
    const live = () => windows.get(novelId) === window;
    const number = window.pending[0];
    if (number !== window.chapterNumber && !window.fetchedFollowing) {
      window.fetchedFollowing = true;
      // Read-ahead chapters the background import has not reached yet are imported now.
      try {
        await linkService.ensureFollowingChapters(novelId, window.chapterNumber, readAhead);
      } catch {
        // A failed fetch only costs read-ahead: those chapters are skipped and the next open tries again.
      }
      return;
    }
    const found = chapterState(novelId, number);
    if (found === 'unsourced' && number === window.chapterNumber) {
      fail(window, number, 'this chapter has no Chinese source to translate from', false);
      return;
    }
    if (found === 'busy') {
      window.current = number;
      await wait(POLL_MS);
      return;
    }
    if (found === 'open') {
      window.current = number;
      try {
        // A range job may claim this chapter meanwhile; whichever finishes second keeps the first one's English.
        await translationService.translateChapter({ novelId, chapterNumber: number, onlyIfUntranslated: true });
      } catch (error) {
        if (!live()) return;
        const attempt = (window.retrying?.chapterNumber === number ? window.retrying.attempt : 0) + 1;
        if (error.retryable !== true || attempt >= MAX_ATTEMPTS) {
          fail(window, number, error.message, error.retryable === true);
          return;
        }
        window.retrying = { chapterNumber: number, attempt, message: error.message };
        await wait(retryMs);
        return;
      }
      window.retrying = null;
    }
    if (!live()) return;
    window.pending = window.pending.slice(1);
    window.current = null;
  }

  function nextWindow() {
    let chosen = null;
    for (const [novelId, window] of windows) {
      if (window.pending.length > 0 && (!chosen || window.requested > chosen[1].requested)) chosen = [novelId, window];
    }
    return chosen;
  }

  async function pump() {
    for (let chosen = nextWindow(); chosen; chosen = nextWindow()) {
      const [novelId, window] = chosen;
      try {
        await step(novelId, window);
      } catch (error) {
        if (windows.get(novelId) === window) fail(window, window.current ?? window.pending[0], error.message, false);
      }
    }
  }

  function status(novelId) {
    const window = windows.get(novelId);
    if (!window) return { chapterNumber: null, pending: [], current: null, retrying: null, error: null };
    return { chapterNumber: window.chapterNumber, pending: window.pending, current: window.current, retrying: window.retrying, error: window.error };
  }

  return {
    // Starts translating chapterNumber and the chapters after it, replacing the novel's previous window.
    read(novelId, chapterNumber) {
      if (!repositories.library.getLanguage(novelId).needsTranslation) return status(novelId);
      const existing = windows.get(novelId);
      if (existing && existing.chapterNumber === chapterNumber && !existing.error) return status(novelId);
      requests += 1;
      windows.set(novelId, {
        chapterNumber,
        pending: Array.from({ length: readAhead + 1 }, (_, index) => chapterNumber + index),
        current: null,
        retrying: null,
        error: null,
        fetchedFollowing: false,
        requested: requests
      });
      worker ??= pump().finally(() => { worker = null; });
      return status(novelId);
    },

    status,

    // True when no novel's reading window has a chapter left to translate.
    isIdle: () => worker === null,

    // For tests: resolves once every window is finished.
    async idle() {
      while (worker) await worker;
    }
  };
}
