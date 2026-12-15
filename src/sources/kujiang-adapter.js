import { SourceFetchError, ValidationError } from '../domain/errors.js';
import { normalizeResolutionText } from './source-resolution-scoring.js';

const SITE = 'kujiang';
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_CATALOG_TIMEOUT_MS = 300_000;
const DEFAULT_CATALOG_MAX_BODY_BYTES = 6_000_000;
export const DEFAULT_MAX_CATALOG_ENTRIES = 12_000;
const PREVIEW_MARKERS = ['本作品网站只提供部分试读', '免费阅读后续章节'];
export const DEFAULT_MAX_CATALOG_CANDIDATES = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;
const REQUEST_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)'
};

function attributesFrom(source) {
  const attributes = {};
  const pattern = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attributes;
}

function classes(attributes) {
  return new Set((attributes.class ?? '').split(/\s+/).filter(Boolean));
}

function matchingElement(html, predicate) {
  const openings = /<([a-z][\w:-]*)\b([^>]*)>/gi;
  for (const opening of html.matchAll(openings)) {
    const tag = opening[1].toLowerCase();
    const attributes = attributesFrom(opening[2]);
    if (!predicate(tag, attributes)) {
      continue;
    }

    const contentStart = opening.index + opening[0].length;
    const tags = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
    tags.lastIndex = contentStart;
    let depth = 1;
    for (const candidate of html.matchAll(tags)) {
      if (candidate.index < contentStart) {
        continue;
      }
      if (candidate[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          return { attributes, content: html.slice(contentStart, candidate.index) };
        }
      } else if (!candidate[0].endsWith('/>')) {
        depth += 1;
      }
    }
  }
  return null;
}

function decodeEntities(value) {
  const named = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"' };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
    const normalized = key.toLowerCase();
    if (normalized in named) {
      return named[normalized];
    }
    const codePoint = normalized.startsWith('#x') ? Number.parseInt(normalized.slice(2), 16) : Number.parseInt(normalized.slice(1), 10);
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
      return entity;
    }
    return String.fromCodePoint(codePoint);
  });
}

function textFromHtml(fragment) {
  return decodeEntities(fragment
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/(?:p|div|li)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ''))
    .replace(/\r/g, '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function withoutNestedElements(html, tag) {
  const elements = new RegExp(`</?${tag}\\b[^>]*>`, 'gi');
  let depth = 0;
  let kept = '';
  let cursor = 0;
  for (const element of html.matchAll(elements)) {
    if (element[0].startsWith('</')) {
      if (depth > 0 && --depth === 0) {
        cursor = element.index + element[0].length;
      }
    } else if (depth === 0) {
      kept += html.slice(cursor, element.index);
      depth = 1;
    } else {
      depth += 1;
    }
  }
  return depth === 0 ? kept + html.slice(cursor) : kept;
}

function renderedHtml(html) {
  return withoutNestedElements(html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ''), 'template');
}

function canonicalNavigationUrl(value, baseUrl) {
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }
  try {
    return canonicalizeKujiangUrl(new URL(value, baseUrl).href);
  } catch {
    return null;
  }
}

function navigationUrl(content, relationship, baseUrl) {
  const anchors = /<a\b([^>]*)>/gi;
  for (const anchor of content.matchAll(anchors)) {
    const attributes = attributesFrom(anchor[1]);
    if (attributes.rel?.toLowerCase() === relationship) {
      const url = canonicalNavigationUrl(attributes.href, baseUrl);
      return url === baseUrl ? null : url;
    }
  }
  const pageLink = matchingElement(content, (tag, attributes) => (
    (tag === 'li' || tag === 'div') && classes(attributes).has(`page_${relationship}`)
  ));
  if (pageLink) {
    const anchor = anchors.exec(pageLink.content);
    if (anchor) {
      const url = canonicalNavigationUrl(attributesFrom(anchor[1]).href, baseUrl);
      return url === baseUrl ? null : url;
    }
  }
  return null;
}

function chapterIds(normalizedUrl) {
  const path = new URL(normalizedUrl).pathname.match(/^\/book\/([1-9]\d*)\/([1-9]\d*)$/);
  return { externalNovelId: path[1], externalChapterId: path[2] };
}

function bookId(normalizedBookUrl) {
  return new URL(normalizedBookUrl).pathname.match(/^\/book\/([1-9]\d*)$/)[1];
}

function requirePositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new ValidationError(`${name} must be a positive integer`);
  return value;
}

function requireAliasArray(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((alias) => typeof alias !== 'string' || !alias.trim())) {
    throw new ValidationError(`${name} must be an array of non-empty strings`);
  }
  return [...new Set(value.map((alias) => alias.trim()))];
}

function requireNormalizedEvidence(evidence) {
  if (evidence === null || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new ValidationError('normalized novel evidence must be an object');
  }
  if (typeof evidence.novelTitle !== 'string' || !evidence.novelTitle || normalizeResolutionText(evidence.novelTitle) !== evidence.novelTitle) {
    throw new ValidationError('normalized novel evidence novelTitle is required');
  }
  if (evidence.author !== null && evidence.author !== undefined && (
    typeof evidence.author !== 'string' || !evidence.author || normalizeResolutionText(evidence.author) !== evidence.author
  )) {
    throw new ValidationError('normalized novel evidence author must be normalized text or null');
  }
  return evidence;
}

export function normalizeKujiangCandidateIdentity(identity) {
  if (identity === null || typeof identity !== 'object' || Array.isArray(identity)) {
    throw new ValidationError('Kujiang candidate identity must be an object');
  }
  const canonicalBookUrl = canonicalizeKujiangBookUrl(identity.bookUrl);
  if (!canonicalBookUrl) throw new ValidationError('Kujiang candidate identity has an unsupported book URL');
  if (typeof identity.novelTitle !== 'string' || !identity.novelTitle.trim()) {
    throw new ValidationError('Kujiang candidate identity novelTitle is required');
  }
  if (identity.author !== undefined && identity.author !== null && (typeof identity.author !== 'string' || !identity.author.trim())) {
    throw new ValidationError('Kujiang candidate identity author must be text or null');
  }
  const chapterTitleAliases = identity.chapterTitleAliases ?? {};
  if (chapterTitleAliases === null || typeof chapterTitleAliases !== 'object' || Array.isArray(chapterTitleAliases)) {
    throw new ValidationError('Kujiang candidate identity chapterTitleAliases must be an object');
  }
  const normalizedChapterTitleAliases = {};
  for (const [externalChapterId, aliases] of Object.entries(chapterTitleAliases)) {
    if (!/^[1-9]\d*$/.test(externalChapterId)) throw new ValidationError('Kujiang candidate identity chapterTitleAliases keys must be chapter IDs');
    normalizedChapterTitleAliases[externalChapterId] = requireAliasArray(aliases, 'Kujiang candidate identity chapterTitleAliases values');
  }
  return {
    canonicalBookUrl,
    novelTitle: identity.novelTitle.trim(),
    novelTitleAliases: requireAliasArray(identity.novelTitleAliases, 'Kujiang candidate identity novelTitleAliases'),
    author: identity.author === undefined ? null : identity.author === null ? null : identity.author.trim(),
    authorAliases: requireAliasArray(identity.authorAliases, 'Kujiang candidate identity authorAliases'),
    chapterTitleAliases: normalizedChapterTitleAliases
  };
}

function matchesNovelEvidence(identity, evidence) {
  return [identity.novelTitle, ...identity.novelTitleAliases]
    .map(normalizeResolutionText)
    .includes(evidence.novelTitle);
}

function chapterContentElement(html) {
  return matchingElement(html, (tag, attributes) => (
    (tag === 'article' || tag === 'div') && (
      'data-chapter-content' in attributes ||
      attributes.id === 'chapterContent' ||
      classes(attributes).has('article-content') ||
      classes(attributes).has('chapter_content') ||
      classes(attributes).has('chapter_main')
    )
  ));
}

function chapterTitleElement(html) {
  const title = matchingElement(html, (tag, attributes) => tag === 'h1' && (
    'data-chapter-title' in attributes ||
    classes(attributes).has('chapter-title') ||
    classes(attributes).has('article-title')
  ));
  if (title) return title;
  const header = matchingElement(html, (tag, attributes) => tag === 'div' && classes(attributes).has('chapter_header'));
  return header ? matchingElement(header.content, (tag) => tag === 'h1') : null;
}

function chapterNavigationElement(html) {
  return matchingElement(html, (tag, attributes) => (
    (tag === 'nav' && ('data-chapter-navigation' in attributes || attributes.id === 'chapter-navigation')) ||
    ((tag === 'div' || tag === 'ul') && classes(attributes).has('chapter_page_change'))
  ));
}

function isChineseStoryParagraph(paragraph) {
  return /[\u3400-\u9fff]/.test(paragraph);
}

function isBoilerplate(attributes) {
  const classNames = classes(attributes);
  return 'data-chapter-boilerplate' in attributes ||
    classNames.has('chapter-boilerplate') ||
    classNames.has('chapter_crumb') ||
    classNames.has('chapter_header') ||
    classNames.has('chapter_page_change');
}

function withoutBoilerplate(content) {
  const elements = /<\/?(p|div|li)\b([^>]*)>/gi;
  let depth = 0;
  let kept = '';
  let cursor = 0;
  for (const element of content.matchAll(elements)) {
    if (element[0].startsWith('</')) {
      if (depth > 0 && --depth === 0) {
        cursor = element.index + element[0].length;
      }
    } else if (depth > 0) {
      depth += 1;
    } else if (isBoilerplate(attributesFrom(element[2]))) {
      kept += content.slice(cursor, element.index);
      depth = 1;
    }
  }
  return depth === 0 ? kept + content.slice(cursor) : kept;
}

function storyParagraphs(content, sourceTitle) {
  const paragraphs = textFromHtml(withoutBoilerplate(content)).split('\n').filter(isChineseStoryParagraph);
  return paragraphs.filter((paragraph) => paragraph !== sourceTitle && !PREVIEW_MARKERS.some((marker) => paragraph.includes(marker)));
}

function hasPreviewMarker(content) {
  return PREVIEW_MARKERS.some((marker) => textFromHtml(content).includes(marker));
}

function readChunk(reader, signal) {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      reader.cancel().catch(() => {});
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', abort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    );
  });
}

export function canonicalizeKujiangUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value || !/^https:\/\/www\.kujiang\.com(?:[/?#]|$)/.test(value)) {
    return null;
  }
  try {
    const url = new URL(value);
    const path = url.pathname.match(/^\/book\/([1-9]\d*)\/([1-9]\d*)$/);
    if (url.protocol !== 'https:' || url.hostname !== 'www.kujiang.com' || url.port || !path) {
      return null;
    }
    return `https://www.kujiang.com/book/${path[1]}/${path[2]}`;
  } catch {
    return null;
  }
}

export function canonicalizeKujiangBookUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value || !/^https:\/\/www\.kujiang\.com\/book\/[1-9]\d*$/.test(value)) {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'www.kujiang.com' || url.port || url.search || url.hash) {
      return null;
    }
    return `https://www.kujiang.com${url.pathname}`;
  } catch {
    return null;
  }
}

function canonicalizeKujiangCatalogUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return null;
  try {
    const url = new URL(value);
    const path = url.pathname.match(/^\/book\/([1-9]\d*)\/catalog$/);
    if (url.protocol !== 'https:' || url.hostname !== 'www.kujiang.com' || url.port || url.search || url.hash || !path) {
      return null;
    }
    return `https://www.kujiang.com/book/${path[1]}/catalog`;
  } catch {
    return null;
  }
}

function isStrictlyIncreasingId(previousId, nextId) {
  return previousId.length < nextId.length || (previousId.length === nextId.length && previousId < nextId);
}

function catalogContainerElement(html) {
  return matchingElement(html, (tag, attributes) => (
    ['div', 'section', 'ul', 'ol'].includes(tag) && (
      'data-book-catalog' in attributes ||
      ['book-catalog', 'chapter-list', 'chapterlist'].includes(attributes.id) ||
      classes(attributes).has('book-catalog') ||
      classes(attributes).has('catalog-list') ||
      classes(attributes).has('kjsection-catalog')
    )
  ));
}

function isCatalogContinuationLink(attributes, catalogUrl) {
  try {
    const target = new URL(attributes.href, catalogUrl);
    const catalog = new URL(catalogUrl);
    const query = [...target.searchParams.entries()];
    const rel = (attributes.rel ?? '').toLowerCase().split(/\s+/);
    const classNames = classes(attributes);
    const isMarked = 'data-catalog-pagination' in attributes || rel.includes('next') || classNames.has('pagination') || classNames.has('pager') || classNames.has('page-next');

    return isMarked &&
      target.origin === catalog.origin &&
      target.pathname === catalog.pathname &&
      !target.hash &&
      query.length === 1 &&
      query[0][0] === 'page' &&
      /^[1-9]\d*$/.test(query[0][1]);
  } catch {
    return false;
  }
}

function catalogHasUnsupportedPagination(content, catalogUrl) {
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const anchor of content.matchAll(anchors)) {
    const attributes = attributesFrom(anchor[1]);
    if (isCatalogContinuationLink(attributes, catalogUrl)) return true;
  }
  return false;
}

export function parseKujiangCatalogHtml(html, canonicalBookUrl, maxCatalogEntries = DEFAULT_MAX_CATALOG_ENTRIES) {
  const normalizedBookUrl = canonicalizeKujiangBookUrl(canonicalBookUrl);
  if (!normalizedBookUrl) throw new ValidationError('unsupported Kujiang book URL');
  if (typeof html !== 'string') throw new ValidationError('source HTML must be text');
  if (!Number.isSafeInteger(maxCatalogEntries) || maxCatalogEntries < 1) throw new ValidationError('maxCatalogEntries must be a positive integer');

  const visibleHtml = renderedHtml(html);
  const catalog = catalogContainerElement(visibleHtml);
  if (!catalog) throw new ValidationError('source HTML is missing a book catalog');
  const catalogUrl = `${normalizedBookUrl}/catalog`;
  if (catalogHasUnsupportedPagination(visibleHtml, catalogUrl)) {
    throw new ValidationError('source HTML uses unsupported catalog pagination');
  }

  const entries = [];
  const sourceUrls = new Set();
  const externalNovelId = bookId(normalizedBookUrl);
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const anchor of catalog.content.matchAll(anchors)) {
    const attributes = attributesFrom(anchor[1]);
    const sourceUrl = canonicalNavigationUrl(attributes.href, catalogUrl);
    if (!sourceUrl) continue;
    const ids = chapterIds(sourceUrl);
    if (ids.externalNovelId !== externalNovelId) {
      throw new ValidationError('source HTML catalog contains a chapter from another book');
    }
    const sourceTitle = textFromHtml(anchor[2]);
    if (!sourceTitle) throw new ValidationError('source HTML catalog has an untitled chapter');
    if (sourceUrls.has(sourceUrl)) throw new ValidationError('source HTML catalog has duplicate chapter URLs');
    const previous = entries.at(-1);
    if (previous && !isStrictlyIncreasingId(previous.externalChapterId, ids.externalChapterId)) {
      throw new ValidationError('source HTML catalog chapter order is not strictly increasing');
    }
    if (entries.length === maxCatalogEntries) throw new ValidationError('source HTML catalog exceeds the entry limit');
    sourceUrls.add(sourceUrl);
    entries.push({
      ordinal: entries.length + 1,
      externalChapterId: ids.externalChapterId,
      sourceUrl,
      normalizedUrl: sourceUrl,
      sourceTitle
    });
  }
  if (entries.length === 0) throw new ValidationError('source HTML catalog has no canonical chapter links');
  return { site: SITE, externalNovelId, canonicalBookUrl: normalizedBookUrl, entries };
}

function metaContent(html, property) {
  for (const meta of html.matchAll(/<meta\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const attributes = attributesFrom(meta[1]);
    if (attributes.property === property) return decodeEntities(attributes.content ?? '').trim();
  }
  return '';
}

const BOOK_STATUSES = { '连载': 'ongoing', '连载中': 'ongoing', '完结': 'completed', '完本': 'completed', '已完结': 'completed' };

export function parseKujiangBookHtml(html) {
  if (typeof html !== 'string') throw new ValidationError('source HTML must be text');
  const visibleHtml = renderedHtml(html);
  const title = metaContent(visibleHtml, 'og:novel:book_name') || metaContent(visibleHtml, 'og:title');
  if (!title) throw new ValidationError('source HTML is not a book page');
  const intro = matchingElement(visibleHtml, (tag, attributes) => attributes.id === 'book_intro');
  const summary = (intro ? textFromHtml(intro.content) : metaContent(visibleHtml, 'og:description'))
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n\n');
  const tagList = matchingElement(visibleHtml, (tag, attributes) => tag === 'ul' && classes(attributes).has('kjaside-tagslist'));
  const tags = tagList ? [...tagList.content.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi)].map((item) => textFromHtml(item[1])).filter((tag) => tag && tag.length <= 60) : [];
  const status = metaContent(visibleHtml, 'og:novel:status');
  return {
    fields: {
      title_original: title.slice(0, 500),
      author: metaContent(visibleHtml, 'og:novel:author').slice(0, 500),
      summary_original: summary.slice(0, 8_000),
      status: BOOK_STATUSES[status] ?? status.slice(0, 500)
    },
    tags: [...new Set(tags)].slice(0, 40),
    coverUrl: metaContent(visibleHtml, 'og:image') || null
  };
}

// The cover URL comes from the page, so only the site's own image host is fetched.
function isKujiangCoverUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && (url.hostname === 'kjcdn.com' || url.hostname.endsWith('.kjcdn.com'));
  } catch {
    return false;
  }
}

const MAX_COVER_BYTES = 2_000_000;

export function parseKujiangChapterHtml(html, sourceUrl) {
  const normalizedUrl = canonicalizeKujiangUrl(sourceUrl);
  if (!normalizedUrl) {
    throw new Error('unsupported Kujiang chapter URL');
  }
  if (typeof html !== 'string') {
    throw new Error('source HTML must be text');
  }

  const visibleHtml = renderedHtml(html);
  const content = chapterContentElement(visibleHtml);
  const title = chapterTitleElement(visibleHtml);
  if (!content || !title) {
    throw new Error('source HTML is missing chapter content or title');
  }
  const sourceTitle = textFromHtml(title.content);
  if (!sourceTitle) {
    throw new Error('source HTML is missing a chapter title');
  }
  const paragraphs = storyParagraphs(content.content, sourceTitle);
  if (paragraphs.length === 0) {
    if (hasPreviewMarker(content.content)) {
      throw new Error('source HTML only provides a preview');
    }
    throw new Error('source HTML has no Chinese story paragraphs');
  }
  const navigation = chapterNavigationElement(visibleHtml);
  const ids = chapterIds(normalizedUrl);

  return {
    site: SITE,
    ...ids,
    novelSourceUrl: `https://www.kujiang.com/book/${ids.externalNovelId}`,
    sourceUrl: normalizedUrl,
    normalizedUrl,
    title: sourceTitle,
    paragraphs,
    previousSourceUrl: navigation ? navigationUrl(navigation.content, 'prev', normalizedUrl) : null,
    nextSourceUrl: navigation ? navigationUrl(navigation.content, 'next', normalizedUrl) : null
  };
}

async function readHtmlBody(response, maxBodyBytes, signal) {
  const contentLength = Number.parseInt(response.headers?.get?.('content-length') ?? '', 10);
  if (Number.isInteger(contentLength) && contentLength > maxBodyBytes) {
    throw new Error('source response exceeds body limit');
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBodyBytes) {
      throw new Error('source response exceeds body limit');
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await readChunk(reader, signal);
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBodyBytes) {
        await reader.cancel();
        throw new Error('source response exceeds body limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

async function fetchHtml(fetchClient, normalizedUrl, timeoutMs, maxBodyBytes, canonicalizeRedirect) {
  let currentUrl = normalizedUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response;
      try {
        response = await fetchClient(currentUrl, {
          headers: REQUEST_HEADERS,
          redirect: 'manual',
          signal: controller.signal
        });
      } catch (error) {
        throw new SourceFetchError('Kujiang source request failed', { cause: error });
      }
      if (REDIRECT_STATUSES.has(response?.status)) {
        let redirectedUrl = null;
        try {
          redirectedUrl = canonicalizeRedirect(new URL(response.headers?.get?.('location'), currentUrl).href);
        } catch {
          redirectedUrl = null;
        }
        if (!redirectedUrl || redirects === MAX_REDIRECTS) {
          throw new SourceFetchError('Kujiang source redirect was rejected');
        }
        currentUrl = redirectedUrl;
        continue;
      }
      if (!response?.ok) {
        throw new SourceFetchError('Kujiang source returned an unsuccessful response');
      }
      if (!response.headers?.get?.('content-type')?.toLowerCase().includes('text/html')) {
        throw new SourceFetchError('Kujiang source returned non-HTML content');
      }
      try {
        return await readHtmlBody(response, maxBodyBytes, controller.signal);
      } catch (error) {
        throw new SourceFetchError('Kujiang source response could not be read', { cause: error });
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new SourceFetchError('Kujiang source redirect limit was reached');
}

export function createKujiangAdapter({
  fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  catalogTimeoutMs = DEFAULT_CATALOG_TIMEOUT_MS,
  catalogMaxBodyBytes = DEFAULT_CATALOG_MAX_BODY_BYTES,
  maxCatalogEntries = DEFAULT_MAX_CATALOG_ENTRIES,
  candidateIdentities = [],
  maxCatalogCandidates = DEFAULT_MAX_CATALOG_CANDIDATES
}) {
  if (!Number.isSafeInteger(maxCatalogEntries) || maxCatalogEntries < 1) {
    throw new ValidationError('maxCatalogEntries must be a positive integer');
  }
  if (!Number.isSafeInteger(maxCatalogCandidates) || maxCatalogCandidates < 1 || maxCatalogCandidates > DEFAULT_MAX_CATALOG_CANDIDATES) {
    throw new ValidationError(`maxCatalogCandidates must be a positive integer no greater than ${DEFAULT_MAX_CATALOG_CANDIDATES}`);
  }
  if (!Array.isArray(candidateIdentities) || candidateIdentities.length > maxCatalogCandidates) {
    throw new ValidationError('candidateIdentities must be a bounded array');
  }
  const configuredCandidates = candidateIdentities.map(normalizeKujiangCandidateIdentity);
  if (new Set(configuredCandidates.map(({ canonicalBookUrl }) => canonicalBookUrl)).size !== configuredCandidates.length) {
    throw new ValidationError('candidateIdentities must not contain duplicate book URLs');
  }

  async function fetchCatalog(bookUrl) {
    const normalizedBookUrl = canonicalizeKujiangBookUrl(bookUrl);
    if (!normalizedBookUrl) throw new ValidationError('unsupported Kujiang book URL');
    const catalogUrl = `${normalizedBookUrl}/catalog`;
    const canonicalizeCatalogRedirect = (value) => {
      const normalizedUrl = canonicalizeKujiangCatalogUrl(value);
      return normalizedUrl === catalogUrl ? catalogUrl : null;
    };
    try {
      const html = await fetchHtml(fetch, catalogUrl, catalogTimeoutMs, catalogMaxBodyBytes, canonicalizeCatalogRedirect);
      return parseKujiangCatalogHtml(html, normalizedBookUrl, maxCatalogEntries);
    } catch (error) {
      if (error instanceof SourceFetchError || error instanceof ValidationError) throw error;
      throw new SourceFetchError('Kujiang source catalog could not be parsed', { cause: error });
    }
  }

  return {
    site: SITE,
    canonicalize: canonicalizeKujiangUrl,
    supports(sourceUrl) {
      return canonicalizeKujiangUrl(sourceUrl) !== null;
    },
    supportsCatalog(bookUrl) {
      return canonicalizeKujiangBookUrl(bookUrl) !== null;
    },
    async fetchChapter(sourceUrl) {
      const normalizedUrl = canonicalizeKujiangUrl(sourceUrl);
      if (!normalizedUrl) {
        throw new Error('unsupported Kujiang chapter URL');
      }
      try {
        return parseKujiangChapterHtml(await fetchHtml(fetch, normalizedUrl, timeoutMs, maxBodyBytes, canonicalizeKujiangUrl), normalizedUrl);
      } catch (error) {
        if (error instanceof SourceFetchError) {
          throw error;
        }
        if (error?.message === 'source HTML only provides a preview') {
          throw new SourceFetchError('Kujiang source only provides a preview', { cause: error, retryable: false });
        }
        throw new SourceFetchError('Kujiang source content could not be parsed', { cause: error });
      }
    },
    fetchCatalog,
    supportsMetadata(bookUrl) {
      return canonicalizeKujiangBookUrl(bookUrl) !== null;
    },
    async fetchMetadata(bookUrl) {
      const normalizedBookUrl = canonicalizeKujiangBookUrl(bookUrl);
      if (!normalizedBookUrl) throw new ValidationError('unsupported Kujiang book URL');
      try {
        return parseKujiangBookHtml(await fetchHtml(fetch, normalizedBookUrl, timeoutMs, maxBodyBytes, canonicalizeKujiangBookUrl));
      } catch (error) {
        if (error instanceof SourceFetchError) throw error;
        throw new SourceFetchError('Kujiang book page could not be parsed', { cause: error });
      }
    },
    async fetchCover(coverUrl) {
      if (!isKujiangCoverUrl(coverUrl)) throw new SourceFetchError('Kujiang cover URL was rejected');
      const response = await fetch(coverUrl, { headers: REQUEST_HEADERS, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!response.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) throw new SourceFetchError('Kujiang cover was not an image');
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > MAX_COVER_BYTES) throw new SourceFetchError('Kujiang cover exceeds the size limit');
        chunks.push(chunk);
      }
      return { contentType, image: Buffer.concat(chunks) };
    },
    async discoverCatalogCandidates(evidence, requestedChapterNumber) {
      const normalizedEvidence = requireNormalizedEvidence(evidence);
      const chapterNumber = requirePositiveInteger(requestedChapterNumber, 'requested chapter number');
      const matches = configuredCandidates.filter((identity) => matchesNovelEvidence(identity, normalizedEvidence));
      const candidates = [];
      for (const identity of matches) {
        const catalog = await fetchCatalog(identity.canonicalBookUrl);
        const entry = catalog.entries.find((catalogEntry) => catalogEntry.ordinal === chapterNumber);
        if (!entry) continue;
        candidates.push({
          id: identity.canonicalBookUrl,
        adapter: 'kujiang-catalog-v1',
          site: catalog.site,
          canonicalBookUrl: catalog.canonicalBookUrl,
          externalNovelId: catalog.externalNovelId,
          novelTitle: identity.novelTitle,
          novelTitleAliases: identity.novelTitleAliases,
          author: identity.author,
          authorAliases: identity.authorAliases,
          chapterNumber,
          chapterTitle: entry.sourceTitle,
          chapterTitleAliases: identity.chapterTitleAliases[entry.externalChapterId] ?? [],
          catalog,
          entry
        });
      }
      return candidates;
    }
  };
}
