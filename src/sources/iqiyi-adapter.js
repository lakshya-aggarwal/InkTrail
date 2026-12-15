import { SourceFetchError, ValidationError } from '../domain/errors.js';
import { normalizeResolutionText } from './source-resolution-scoring.js';

const SITE = 'iqiyi';
const HOST = 'wenxue.iqiyi.com';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CATALOG_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_MAX_CATALOG_ENTRIES = 12_000;
const DEFAULT_MAX_CATALOG_PAGES = 200;
const DEFAULT_MAX_CATALOG_CANDIDATES = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;
const REQUEST_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)'
};

function textFromHtml(value) {
  return value.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/\s+/g, ' ').trim();
}

function sourceUrlFromParts(bookId, chapterId) {
  return `https://${HOST}/book/reader-${bookId}-${chapterId}.html`;
}

function catalogUrlFromParts(bookId, page) {
  return `https://${HOST}/book/catalog-${bookId}-${page}.html`;
}

function urlParts(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== HOST || url.username || url.password) return null;
    return { url, pathname: url.pathname };
  } catch {
    return null;
  }
}

export function canonicalizeIqiyiUrl(value) {
  const parsed = urlParts(value);
  const match = parsed?.pathname.match(/^\/book\/reader-([a-z0-9]+)-([a-z0-9]+)\.html$/i);
  return match ? sourceUrlFromParts(match[1].toLowerCase(), match[2].toLowerCase()) : null;
}

export function canonicalizeIqiyiBookUrl(value) {
  const parsed = urlParts(value);
  const detail = parsed?.pathname.match(/^\/book\/detail-([a-z0-9]+)\.html$/i);
  const reader = parsed?.pathname.match(/^\/book\/reader-([a-z0-9]+)-[a-z0-9]+\.html$/i);
  const catalog = parsed?.pathname.match(/^\/book\/catalog-([a-z0-9]+)-[1-9]\d*\.html$/i);
  const bookId = detail?.[1] ?? reader?.[1] ?? catalog?.[1];
  return bookId ? `https://${HOST}/book/detail-${bookId.toLowerCase()}.html` : null;
}

function canonicalizeIqiyiCatalogUrl(value) {
  const parsed = urlParts(value);
  const match = parsed?.pathname.match(/^\/book\/catalog-([a-z0-9]+)-([1-9]\d*)\.html$/i);
  return match ? catalogUrlFromParts(match[1].toLowerCase(), Number(match[2])) : null;
}

function chapterParts(sourceUrl) {
  const normalizedUrl = canonicalizeIqiyiUrl(sourceUrl);
  if (!normalizedUrl) return null;
  const [, bookId, chapterId] = new URL(normalizedUrl).pathname.match(/^\/book\/reader-([a-z0-9]+)-([a-z0-9]+)\.html$/i);
  return { normalizedUrl, externalNovelId: bookId, externalChapterId: chapterId };
}

function requireText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${name} is required`);
  return value.trim();
}

function requireAliasArray(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) throw new ValidationError(`${name} must be an array of non-empty strings`);
  return [...new Set(value.map((item) => item.trim()))];
}

export function normalizeIqiyiCandidateIdentity(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('source identity must be an object');
  const canonicalBookUrl = canonicalizeIqiyiBookUrl(input.bookUrl);
  if (!canonicalBookUrl) throw new ValidationError('unsupported iQiyi book URL');
  const aliases = input.chapterTitleAliases ?? {};
  if (aliases === null || typeof aliases !== 'object' || Array.isArray(aliases)) throw new ValidationError('chapterTitleAliases must be an object');
  const normalizedAliases = {};
  for (const [chapterId, values] of Object.entries(aliases)) {
    if (!/^[a-z0-9]+$/i.test(chapterId)) throw new ValidationError('chapterTitleAliases keys must be iQiyi chapter IDs');
    normalizedAliases[chapterId.toLowerCase()] = requireAliasArray(values, 'chapterTitleAliases values');
  }
  const author = input.author === undefined || input.author === null ? null : requireText(input.author, 'author');
  return {
    site: SITE,
    canonicalBookUrl,
    novelTitle: requireText(input.novelTitle, 'novelTitle'),
    novelTitleAliases: requireAliasArray(input.novelTitleAliases, 'novelTitleAliases'),
    author,
    authorAliases: requireAliasArray(input.authorAliases, 'authorAliases'),
    chapterTitleAliases: normalizedAliases
  };
}

function parsePageCount(html, bookId) {
  let highest = 1;
  const pattern = /href\s*=\s*["']([^"']*\/book\/catalog-[^"']+)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const target = new URL(match[1].replace(/^\/\//, 'https://'), `https://${HOST}`).href;
    const path = new URL(target).pathname.match(new RegExp(`^/book/catalog-${bookId}-([1-9]\\d*)\\.html$`, 'i'));
    if (path) highest = Math.max(highest, Number(path[1]));
  }
  return highest;
}

export function parseIqiyiCatalogPageHtml(html, { bookUrl, page, maxCatalogPages = DEFAULT_MAX_CATALOG_PAGES }) {
  const canonicalBookUrl = canonicalizeIqiyiBookUrl(bookUrl);
  if (!canonicalBookUrl || !Number.isSafeInteger(page) || page < 1 || typeof html !== 'string') throw new Error('invalid iQiyi catalog page');
  const bookId = new URL(canonicalBookUrl).pathname.match(/^\/book\/detail-([a-z0-9]+)\.html$/i)[1];
  const entries = [];
  const pattern = /<div\b([^>]*\bclass=["'][^"']*\bcatalog-chapter\b[^"']*["'][^>]*)>([\s\S]*?)<\/div>/gi;
  for (const match of html.matchAll(pattern)) {
    const chapterId = match[1].match(/\bdata-chapter-id=["']([a-z0-9]+)["']/i)?.[1]?.toLowerCase();
    const anchor = match[2].match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    const sourceUrl = anchor && canonicalizeIqiyiUrl(new URL(anchor[1].replace(/^\/\//, 'https://'), `https://${HOST}`).href);
    if (!chapterId || !sourceUrl || !anchor) throw new Error('iQiyi catalog has an invalid chapter entry');
    const ids = chapterParts(sourceUrl);
    if (ids.externalNovelId !== bookId || ids.externalChapterId !== chapterId) throw new Error('iQiyi catalog mixes books or chapter IDs');
    const sourceTitle = textFromHtml(anchor[2]);
    const matchedOrdinal = sourceTitle.match(/^第\s*(\d+)/)?.[1];
    const ordinal = matchedOrdinal === undefined ? null : Number(matchedOrdinal);
    if (!sourceTitle || (ordinal !== null && (!Number.isSafeInteger(ordinal) || ordinal < 1))) throw new Error('iQiyi catalog has an invalid chapter number');
    entries.push({ ordinal, externalChapterId: chapterId, sourceUrl, normalizedUrl: sourceUrl, sourceTitle });
  }
  if (entries.length === 0) throw new Error('iQiyi catalog has no canonical chapter links');
  const pageCount = parsePageCount(html, bookId);
  if (pageCount > maxCatalogPages) throw new Error('iQiyi catalog exceeds page limit');
  return { site: SITE, externalNovelId: bookId, canonicalBookUrl, page, pageCount, entries };
}

export function parseIqiyiChapterHtml(html, sourceUrl) {
  const ids = chapterParts(sourceUrl);
  if (!ids || typeof html !== 'string') throw new Error('invalid iQiyi chapter');
  const title = textFromHtml(html.match(/<strong\b[^>]*\bclass=["'][^"']*\breader-chapter-tit\b[^"']*["'][^>]*>([\s\S]*?)<\/strong>/i)?.[1] ?? '');
  const article = html.match(/<div\b[^>]*\bclass=["'][^"']*\breader-article\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
  if (!title || !article) throw new Error('iQiyi chapter is missing title or content');
  const paragraphs = article.split(/<p\b[^>]*>/i).map(textFromHtml).filter((paragraph) => /\p{Script=Han}/u.test(paragraph));
  if (paragraphs.length === 0) throw new Error('iQiyi chapter has no Chinese story paragraphs');
  const navigation = (id) => {
    const href = html.match(new RegExp(`<a\\b[^>]*\\bid=["'][^"']*${id}[^"']*["'][^>]*\\bhref=["']([^"']+)["']`, 'i'))?.[1];
    return href ? canonicalizeIqiyiUrl(new URL(href.replace(/^\/\//, 'https://'), `https://${HOST}`).href) : null;
  };
  return { site: SITE, ...ids, novelSourceUrl: `https://${HOST}/book/detail-${ids.externalNovelId}.html`, sourceUrl: ids.normalizedUrl, normalizedUrl: ids.normalizedUrl, title, paragraphs, previousSourceUrl: navigation('prevChpater'), nextSourceUrl: navigation('nextChpater') };
}

async function fetchHtml(fetchClient, normalizedUrl, timeoutMs, maxBodyBytes, canonicalizeRedirect) {
  let currentUrl = normalizedUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response;
      try {
        response = await fetchClient(currentUrl, { headers: REQUEST_HEADERS, redirect: 'manual', signal: controller.signal });
      } catch (error) {
        throw new SourceFetchError('iQiyi source request failed', { cause: error });
      }
      if (REDIRECT_STATUSES.has(response?.status)) {
        let redirectedUrl = null;
        try { redirectedUrl = canonicalizeRedirect(new URL(response.headers?.get?.('location'), currentUrl).href); } catch { redirectedUrl = null; }
        if (!redirectedUrl || redirects === MAX_REDIRECTS) throw new SourceFetchError('iQiyi source redirect was rejected');
        currentUrl = redirectedUrl;
        continue;
      }
      if (!response?.ok) throw new SourceFetchError('iQiyi source returned an unsuccessful response');
      if (!response.headers?.get?.('content-type')?.toLowerCase().includes('text/html')) throw new SourceFetchError('iQiyi source returned non-HTML content');
      const contentLength = Number.parseInt(response.headers.get('content-length') ?? '', 10);
      if (Number.isInteger(contentLength) && contentLength > maxBodyBytes) throw new SourceFetchError('iQiyi source response exceeds body limit');
      try {
        const body = await response.text();
        if (controller.signal.aborted || new TextEncoder().encode(body).byteLength > maxBodyBytes) throw new Error('source response exceeds body limit');
        return body;
      } catch (error) {
        throw new SourceFetchError('iQiyi source response could not be read', { cause: error });
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new SourceFetchError('iQiyi source redirect limit was reached');
}

function requireNormalizedEvidence(evidence) {
  if (evidence === null || typeof evidence !== 'object' || Array.isArray(evidence) || typeof evidence.novelTitle !== 'string' || normalizeResolutionText(evidence.novelTitle) !== evidence.novelTitle) throw new ValidationError('normalized novel evidence novelTitle is required');
  return evidence;
}

export function createIqiyiAdapter({ fetch, timeoutMs = DEFAULT_TIMEOUT_MS, catalogTimeoutMs = DEFAULT_CATALOG_TIMEOUT_MS, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, maxCatalogEntries = DEFAULT_MAX_CATALOG_ENTRIES, maxCatalogPages = DEFAULT_MAX_CATALOG_PAGES, candidateIdentities = [], maxCatalogCandidates = DEFAULT_MAX_CATALOG_CANDIDATES }) {
  if (!Number.isSafeInteger(maxCatalogEntries) || maxCatalogEntries < 1 || !Number.isSafeInteger(maxCatalogPages) || maxCatalogPages < 1) throw new ValidationError('iQiyi catalog limits must be positive integers');
  if (!Number.isSafeInteger(maxCatalogCandidates) || maxCatalogCandidates < 1 || maxCatalogCandidates > DEFAULT_MAX_CATALOG_CANDIDATES || !Array.isArray(candidateIdentities) || candidateIdentities.length > maxCatalogCandidates) throw new ValidationError('candidateIdentities must be a bounded array');
  const configuredCandidates = candidateIdentities.map(normalizeIqiyiCandidateIdentity);
  if (new Set(configuredCandidates.map(({ canonicalBookUrl }) => canonicalBookUrl)).size !== configuredCandidates.length) throw new ValidationError('candidateIdentities must not contain duplicate book URLs');

  async function fetchCatalogPage(canonicalBookUrl, page) {
    const bookId = new URL(canonicalBookUrl).pathname.match(/^\/book\/detail-([a-z0-9]+)\.html$/i)[1];
    const catalogUrl = catalogUrlFromParts(bookId, page);
    const html = await fetchHtml(fetch, catalogUrl, catalogTimeoutMs, maxBodyBytes, (target) => canonicalizeIqiyiCatalogUrl(target) === catalogUrl ? catalogUrl : null);
    return parseIqiyiCatalogPageHtml(html, { bookUrl: canonicalBookUrl, page, maxCatalogPages });
  }

  async function fetchCatalogEntry(bookUrl, ordinal) {
    const canonicalBookUrl = canonicalizeIqiyiBookUrl(bookUrl);
    if (!canonicalBookUrl) throw new ValidationError('unsupported iQiyi book URL');
    if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new ValidationError('chapterNumber must be a positive integer');
    try {
      const first = await fetchCatalogPage(canonicalBookUrl, 1);
      const pageSize = first.entries.length;
      const page = Math.ceil(ordinal / pageSize);
      if (page > first.pageCount) return null;
      const catalogPage = page === 1 ? first : await fetchCatalogPage(canonicalBookUrl, page);
      if (page < first.pageCount && catalogPage.entries.length !== pageSize) throw new Error('iQiyi catalog page is incomplete');
      const entry = catalogPage.entries[ordinal - ((page - 1) * pageSize) - 1];
      if (!entry || (entry.ordinal !== null && entry.ordinal !== ordinal)) throw new Error('iQiyi catalog chapter order is inconsistent');
      return { ...entry, ordinal };
    } catch (error) {
      if (error instanceof SourceFetchError || error instanceof ValidationError) throw error;
      throw new SourceFetchError('iQiyi source catalog could not be parsed', { cause: error });
    }
  }

  async function fetchCatalog(bookUrl) {
    const canonicalBookUrl = canonicalizeIqiyiBookUrl(bookUrl);
    if (!canonicalBookUrl) throw new ValidationError('unsupported iQiyi book URL');
    const bookId = new URL(canonicalBookUrl).pathname.match(/^\/book\/detail-([a-z0-9]+)\.html$/i)[1];
    try {
      const first = await fetchCatalogPage(canonicalBookUrl, 1);
      const pages = [first];
      for (let page = 2; page <= first.pageCount; page += 1) pages.push(await fetchCatalogPage(canonicalBookUrl, page));
      const pageSize = first.entries.length;
      const entries = pages.flatMap((catalogPage, pageIndex) => {
        if (catalogPage.page !== first.pageCount && catalogPage.entries.length !== pageSize) throw new Error('iQiyi catalog page is incomplete');
        return catalogPage.entries.map((entry, entryIndex) => {
          const ordinal = pageIndex * pageSize + entryIndex + 1;
          if (entry.ordinal !== null && entry.ordinal !== ordinal) throw new Error('iQiyi catalog chapter order is inconsistent');
          return { ...entry, ordinal };
        });
      });
      if (entries.length > maxCatalogEntries || new Set(entries.map((entry) => entry.sourceUrl)).size !== entries.length) throw new Error('iQiyi catalog has duplicate chapters or exceeds entry limit');
      return { site: SITE, externalNovelId: bookId, canonicalBookUrl, entries };
    } catch (error) {
      if (error instanceof SourceFetchError || error instanceof ValidationError) throw error;
      throw new SourceFetchError('iQiyi source catalog could not be parsed', { cause: error });
    }
  }

  return {
    site: SITE,
    canonicalize: canonicalizeIqiyiUrl,
    supports(sourceUrl) { return canonicalizeIqiyiUrl(sourceUrl) !== null; },
    supportsCatalog(bookUrl) { return canonicalizeIqiyiBookUrl(bookUrl) !== null; },
    async fetchChapter(sourceUrl) {
      const normalizedUrl = canonicalizeIqiyiUrl(sourceUrl);
      if (!normalizedUrl) throw new Error('unsupported iQiyi chapter URL');
      try { return parseIqiyiChapterHtml(await fetchHtml(fetch, normalizedUrl, timeoutMs, maxBodyBytes, canonicalizeIqiyiUrl), normalizedUrl); } catch (error) {
        if (error instanceof SourceFetchError) throw error;
        throw new SourceFetchError('iQiyi source content could not be parsed', { cause: error });
      }
    },
    fetchCatalog,
    fetchCatalogEntry,
    async discoverCatalogCandidates(evidence, requestedChapterNumber) {
      const normalizedEvidence = requireNormalizedEvidence(evidence);
      if (!Number.isSafeInteger(requestedChapterNumber) || requestedChapterNumber < 1) throw new ValidationError('requested chapter number must be a positive integer');
      const candidates = [];
      for (const identity of configuredCandidates.filter((candidate) => [candidate.novelTitle, ...candidate.novelTitleAliases].map(normalizeResolutionText).includes(normalizedEvidence.novelTitle))) {
        const catalog = await fetchCatalog(identity.canonicalBookUrl);
        const entry = catalog.entries.find((candidate) => candidate.ordinal === requestedChapterNumber);
        if (entry) candidates.push({ id: identity.canonicalBookUrl, adapter: 'iqiyi-catalog-v1', site: SITE, canonicalBookUrl: catalog.canonicalBookUrl, externalNovelId: catalog.externalNovelId, novelTitle: identity.novelTitle, novelTitleAliases: identity.novelTitleAliases, author: identity.author, authorAliases: identity.authorAliases, chapterNumber: requestedChapterNumber, chapterTitle: entry.sourceTitle, chapterTitleAliases: identity.chapterTitleAliases[entry.externalChapterId] ?? [], catalog, entry });
      }
      return candidates;
    }
  };
}
