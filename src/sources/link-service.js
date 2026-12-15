import { ConflictError, NotFoundError, ValidationError } from '../domain/errors.js';
import { titleChapterNumber } from './chapter-number.js';
import { canonicalizeNovelPingChapterUrl } from './novelping-extractor.js';

const WEB_SITE = 'novelping';
// How far from its expected place a chapter is looked for when the two sites number chapters differently.
const MATCH_WINDOW = 80;
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

function requireUrl(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${name} is required`);
  return value.trim();
}

// return-of-the-war-god -> Return of the War God
function titleFromSlug(slug) {
  return slug.split('-').map((word, index) => (index > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1))).join(' ');
}

function novelPingParts(url) {
  const canonical = canonicalizeNovelPingChapterUrl(url);
  if (!canonical) return null;
  const [, slug, number] = canonical.match(/^https:\/\/novelping\.com\/book\/([^/]+)\/chapter-([1-9]\d*)/);
  return { bookUrl: `https://novelping.com/book/${slug}`, slug, webChapterNumber: Number(number) };
}

// Turns any pasted chapter or book link into a novel and a chapter to open, the way the legacy reader took one URL and
// showed the chapter. Novels, catalogs and chapters are created on the way; the rest of the book imports in the background.
export function createLinkService({ repositories, adapterRegistry, sourceCatalogService, sourceImportService, jobService }) {
  const links = repositories.webLinks;

  async function startImport(novelId, snapshot) {
    const missing = snapshot.entries.filter((entry) => links.chapterNumberForSource(novelId, entry.normalizedUrl) === null).length;
    if (missing > 0) await jobService.createSourceImportCatalogJob({ novelId, type: 'source_import_catalog', target: { catalogId: snapshot.catalog.id } });
    return missing;
  }

  // The chapter for a catalog entry, imported now if the novel does not have it yet.
  async function ensureChapter(novelId, catalogId, entry, prefetched = null) {
    const existing = links.chapterNumberForSource(novelId, entry.normalizedUrl);
    if (existing !== null) return existing;
    const chapterNumber = repositories.jobs.chapterNumberForCatalogEntry({ catalogId, ordinal: entry.ordinal });
    const imported = await sourceImportService.importChapter({ novelId, sourceUrl: entry.sourceUrl, chapterNumber }, prefetched);
    return imported.chapter.chapterNumber;
  }

  async function openSourceLink(url, { novelId = null, title = null } = {}) {
    const chapterAdapter = adapterRegistry.getAdapter(url);
    let bookUrl = url;
    let chapterUrl = null;
    let chapter = null;
    if (chapterAdapter) {
      chapter = await chapterAdapter.fetchChapter(url);
      chapterUrl = chapter.normalizedUrl;
      bookUrl = chapter.novelSourceUrl;
    }
    const catalogAdapter = adapterRegistry.getCatalogAdapter(bookUrl);
    if (!catalogAdapter) throw new ValidationError('Paste a chapter or book link from Kujiang, iQiyi, Piaotia or NovelPing.');
    const catalog = await catalogAdapter.fetchCatalog(bookUrl);
    const owner = repositories.sources.findNovelSourceByCanonicalUrl({ site: catalog.site, normalizedUrl: catalog.canonicalBookUrl })?.novelId ?? null;
    if (owner && novelId && owner !== novelId) throw new ConflictError('this source book already belongs to another novel');
    let targetNovelId = owner ?? novelId;
    const created = targetNovelId === null;
    // A book link reopens the novel where reading stopped, or starts a new one at its first chapter.
    const progress = !chapterUrl && !created ? repositories.progress.getReadingProgress(targetNovelId) : null;
    const wanted = chapterUrl ? catalog.entries.find((candidate) => candidate.normalizedUrl === chapterUrl) : progress ? null : catalog.entries[0];
    if (!progress && !wanted) throw new NotFoundError(chapterUrl ? 'this chapter is not in the source chapter list yet' : 'this source book has no chapters yet');
    // Every download happens before a new novel is created, so a failed fetch leaves nothing half made on the shelf.
    if (wanted && !chapter && (created || links.chapterNumberForSource(targetNovelId, wanted.normalizedUrl) === null)) {
      chapter = await adapterRegistry.getAdapter(wanted.sourceUrl).fetchChapter(wanted.sourceUrl);
    }
    if (created) {
      const metadataTitle = catalog.novelTitle ?? (catalogAdapter.fetchMetadata ? (await catalogAdapter.fetchMetadata(catalog.canonicalBookUrl).catch(() => null))?.fields?.title_original ?? null : null);
      targetNovelId = repositories.novels.createNovel({ title: title ?? metadataTitle ?? chapter?.title ?? catalog.canonicalBookUrl }).id;
    }
    const { snapshot } = await sourceCatalogService.discoverCatalogSnapshot({ novelId: targetNovelId, bookUrl: catalog.canonicalBookUrl }, catalog);
    if (progress) return { novelId: targetNovelId, chapterNumber: progress.chapterNumber, created, importing: await startImport(targetNovelId, snapshot) };
    const entry = snapshot.entries.find((candidate) => candidate.normalizedUrl === wanted.normalizedUrl);
    const chapterNumber = await ensureChapter(targetNovelId, snapshot.catalog.id, entry, chapter);
    return { novelId: targetNovelId, chapterNumber, created, importing: await startImport(targetNovelId, snapshot) };
  }

  // The reader chapter whose title carries the English site's chapter number, looked for around where earlier matches
  // say it should be. Chapters not imported yet are looked for in the latest source chapter list.
  async function chapterForWebNumber(novelId, webChapterNumber) {
    const anchors = links.listAnchors(novelId, WEB_SITE);
    const nearest = anchors.sort((a, b) => Math.abs(a.webChapterNumber - webChapterNumber) - Math.abs(b.webChapterNumber - webChapterNumber))[0];
    const expected = nearest ? nearest.chapterNumber + (webChapterNumber - nearest.webChapterNumber) : webChapterNumber;
    const from = Math.max(1, expected - MATCH_WINDOW);
    const to = expected + MATCH_WINDOW;
    const candidates = links.listChapters(novelId, from, to)
      .filter((chapter) => titleChapterNumber(chapter.title) === webChapterNumber)
      .map((chapter) => ({ chapterNumber: chapter.chapterNumber, entry: null }));
    const catalog = links.latestCatalog(novelId);
    if (catalog) {
      for (const entry of links.listCatalogEntries(catalog.id, from, to)) {
        if (titleChapterNumber(entry.sourceTitle) !== webChapterNumber || links.chapterNumberForSource(novelId, entry.normalizedUrl) !== null) continue;
        candidates.push({ chapterNumber: repositories.jobs.chapterNumberForCatalogEntry({ catalogId: catalog.id, ordinal: entry.ordinal }), entry });
      }
    }
    candidates.sort((a, b) => Math.abs(a.chapterNumber - expected) - Math.abs(b.chapterNumber - expected));
    const [best, second] = candidates;
    if (!best) throw new NotFoundError(`chapter ${webChapterNumber} could not be matched to a source chapter; paste its Chinese chapter link once and later links will follow`);
    if (second && Math.abs(second.chapterNumber - expected) === Math.abs(best.chapterNumber - expected)) {
      throw new ConflictError(`chapter ${webChapterNumber} matches more than one source chapter; paste its Chinese chapter link to choose`);
    }
    return best.entry ? ensureChapter(novelId, catalog.id, best.entry) : best.chapterNumber;
  }

  async function openNovelPingLink(parts, { sourceUrl = null, novelId = null } = {}) {
    const linked = links.findNovelForBook(WEB_SITE, parts.bookUrl);
    if (linked && novelId && linked !== novelId) throw new ConflictError('this English book is already linked to another novel');
    if (sourceUrl) {
      const opened = await openSourceLink(sourceUrl, { novelId: linked ?? novelId, title: titleFromSlug(parts.slug) });
      links.linkBook({ site: WEB_SITE, bookUrl: parts.bookUrl, novelId: opened.novelId });
      // An explicit pair is the most reliable anchor for placing later chapters of this book.
      links.linkChapter({ novelId: opened.novelId, site: WEB_SITE, webChapterNumber: parts.webChapterNumber, chapterNumber: opened.chapterNumber });
      return opened;
    }
    const targetNovelId = linked ?? novelId;
    if (!targetNovelId) return { needsSource: true, bookUrl: parts.bookUrl, suggestedTitle: titleFromSlug(parts.slug) };
    repositories.novels.getNovel(targetNovelId);
    const chapterNumber = await chapterForWebNumber(targetNovelId, parts.webChapterNumber);
    links.linkBook({ site: WEB_SITE, bookUrl: parts.bookUrl, novelId: targetNovelId });
    links.linkChapter({ novelId: targetNovelId, site: WEB_SITE, webChapterNumber: parts.webChapterNumber, chapterNumber });
    return { novelId: targetNovelId, chapterNumber, created: false, importing: 0 };
  }

  return {
    async openLink(input) {
      const url = requireUrl(input?.url, 'url');
      const sourceUrl = input?.sourceUrl ? requireUrl(input.sourceUrl, 'sourceUrl') : null;
      const novelId = input?.novelId ? requireUrl(input.novelId, 'novelId') : null;
      const parts = novelPingParts(url);
      if (parts) return openNovelPingLink(parts, { sourceUrl, novelId });
      if (sourceUrl) throw new ValidationError('a Chinese source link goes with a NovelPing link only');
      return openSourceLink(url, { novelId });
    },

    // Fetches the source's chapter list again and imports whatever is new, as the legacy reader followed "next" links.
    // Imports the next chapters after a reader chapter from the latest source chapter list, so reading ahead has
    // something to translate even before the background import reaches them. Returns their reader chapter numbers.
    async ensureFollowingChapters(novelId, chapterNumber, count) {
      const catalog = links.latestCatalog(novelId);
      if (!catalog) return [];
      const numbers = [];
      for (const entry of links.catalogEntriesAfterChapter(catalog.id, novelId, chapterNumber, count)) {
        numbers.push(await ensureChapter(novelId, catalog.id, entry));
      }
      return numbers;
    },

    async checkForNewChapters(novelId) {
      repositories.novels.getNovel(novelId);
      const latest = links.latestCatalog(novelId);
      if (!latest) throw new ConflictError('this novel has no source chapter list to check');
      const catalogAdapter = adapterRegistry.getCatalogAdapter(latest.canonicalBookUrl);
      if (!catalogAdapter) throw new ConflictError('this novel source can no longer be checked');
      const catalog = await catalogAdapter.fetchCatalog(latest.canonicalBookUrl);
      const known = links.catalogEntryUrls(latest.id);
      const { snapshot } = await sourceCatalogService.discoverCatalogSnapshot({ novelId, bookUrl: catalog.canonicalBookUrl }, catalog);
      // New means newly listed by the source; importing also counts listed chapters a running import has not reached yet.
      const newChapters = snapshot.entries.filter((entry) => !known.has(entry.normalizedUrl)).length;
      return { newChapters, importing: await startImport(novelId, snapshot), chapterCount: snapshot.entries.length };
    }
  };
}
