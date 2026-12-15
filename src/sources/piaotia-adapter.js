import { SourceFetchError, ValidationError } from '../domain/errors.js';
import { titleChapterNumber } from './chapter-number.js';

const SITE = 'piaotia';
const HOST = 'www.piaotia.com';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BODY_BYTES = 4_000_000;
// One novel on this site already lists more than 16,000 chapters across its volumes.
const DEFAULT_MAX_CATALOG_ENTRIES = 40_000;
// The site throttles fast clients, so requests are spaced like the legacy reader spaced them.
const DEFAULT_MIN_INTERVAL_MS = 500;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;
const REQUEST_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
};
const BOILERPLATE = /最新网址|手机阅读|加入书架|返回目录|快捷键|更新时间|飘天文学|返回书页|推荐本书|PT文学/;

function decodeEntities(value) {
  return value.replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&amp;/gi, '&');
}

function textFromHtml(value) {
  return decodeEntities(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function urlParts(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['www.piaotia.com', 'piaotia.com'].includes(url.hostname) || url.username || url.password) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

const bookUrlFromParts = (group, bookId) => `https://${HOST}/html/${group}/${bookId}/`;

export function canonicalizePiaotiaUrl(value) {
  const match = urlParts(value)?.match(/^\/html\/(\d+)\/(\d+)\/([1-9]\d*)\.html$/);
  return match ? `${bookUrlFromParts(match[1], match[2])}${match[3]}.html` : null;
}

// Chapter links, the chapter list and the book page all name the same book.
export function canonicalizePiaotiaBookUrl(value) {
  const pathname = urlParts(value);
  const match = pathname?.match(/^\/html\/(\d+)\/(\d+)\/(?:index\.html|[1-9]\d*\.html)?$/) ?? pathname?.match(/^\/bookinfo\/(\d+)\/(\d+)\.html$/);
  return match ? bookUrlFromParts(match[1], match[2]) : null;
}

function bookIds(canonicalBookUrl) {
  const [, group, bookId] = new URL(canonicalBookUrl).pathname.match(/^\/html\/(\d+)\/(\d+)\/$/);
  return { group, bookId };
}

function chapterParts(sourceUrl) {
  const normalizedUrl = canonicalizePiaotiaUrl(sourceUrl);
  if (!normalizedUrl) return null;
  const [, group, bookId, chapterId] = new URL(normalizedUrl).pathname.match(/^\/html\/(\d+)\/(\d+)\/(\d+)\.html$/);
  return { normalizedUrl, externalNovelId: `${group}/${bookId}`, externalChapterId: `${group}/${bookId}/${chapterId}`, novelSourceUrl: bookUrlFromParts(group, bookId) };
}

function resolveChapterLink(href, sourceUrl) {
  try {
    return canonicalizePiaotiaUrl(new URL(href, sourceUrl).href);
  } catch {
    return null;
  }
}

export function parsePiaotiaCatalogHtml(html, bookUrl, maxCatalogEntries = DEFAULT_MAX_CATALOG_ENTRIES) {
  const canonicalBookUrl = canonicalizePiaotiaBookUrl(bookUrl);
  if (!canonicalBookUrl || typeof html !== 'string') throw new Error('invalid Piaotia catalog');
  const { group, bookId } = bookIds(canonicalBookUrl);
  const list = html.match(/<div\b[^>]*\bclass=["']centent["'][^>]*>([\s\S]*)$/i)?.[1] ?? html;
  const links = [];
  const seen = new Set();
  for (const match of list.matchAll(/<a\b[^>]*\bhref=["']([1-9]\d*)\.html["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const sourceUrl = `${canonicalBookUrl}${match[1]}.html`;
    if (seen.has(sourceUrl)) continue;
    seen.add(sourceUrl);
    const chapterTitle = textFromHtml(match[2]);
    if (!chapterTitle) throw new Error('Piaotia catalog has an empty chapter title');
    links.push({ externalChapterId: match[1], sourceUrl, chapterTitle });
  }
  if (links.length === 0) throw new Error('Piaotia catalog has no chapter links');
  // The list rarely labels its volumes, so, as the legacy reader did, a new volume starts wherever numbering restarts at chapter 1.
  let volume = 0;
  let previousNumber = null;
  const volumes = links.map(({ chapterTitle }) => {
    const number = titleChapterNumber(chapterTitle);
    if (number === 1 && previousNumber !== 1) volume += 1;
    if (number !== null) previousNumber = number;
    return Math.max(volume, 1);
  });
  const named = volumes.at(-1) > 1;
  const entries = links.map(({ externalChapterId, sourceUrl, chapterTitle }, index) => ({
    ordinal: index + 1,
    externalChapterId: `${group}/${bookId}/${externalChapterId}`,
    sourceUrl,
    normalizedUrl: sourceUrl,
    sourceTitle: named ? `第${volumes[index]}卷 ${chapterTitle.replace(/^第.+?卷\s*/, '')}` : chapterTitle
  }));
  if (entries.length > maxCatalogEntries) throw new Error('Piaotia catalog exceeds entry limit');
  const novelTitle = textFromHtml(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '').replace(/最新章节$/, '').trim() || null;
  return { site: SITE, externalNovelId: `${group}/${bookId}`, canonicalBookUrl, novelTitle, entries };
}

export function parsePiaotiaChapterHtml(html, sourceUrl) {
  const ids = chapterParts(sourceUrl);
  if (!ids || typeof html !== 'string') throw new Error('invalid Piaotia chapter');
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '';
  // The heading starts with a link to the book; the rest names the volume and chapter.
  const title = textFromHtml(heading.replace(/<a\b[^>]*>[\s\S]*?<\/a>/i, ''));
  const body = html.match(/<div\b[^>]*\bclass=["']toplink["'][^>]*>[\s\S]*?<\/div>([\s\S]*?)<div\b[^>]*\bclass=["']bottomlink["']/i)?.[1];
  if (!title || body === undefined) throw new Error('Piaotia chapter is missing title or content');
  const chapterName = title.replace(/^第.+?卷\s*/, '');
  const paragraphs = body
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<table\b[\s\S]*?<\/table>/gi, '')
    .split(/<br\s*\/?>|<\/p>/i)
    .map(textFromHtml)
    .filter((line) => /\p{Script=Han}/u.test(line) && !BOILERPLATE.test(line))
    // The site repeats the chapter heading as the first line of the text.
    .filter((line, index) => index > 0 || line.replace(/[()（）\s]/g, '') !== chapterName.replace(/\s/g, ''));
  if (paragraphs.length === 0) throw new Error('Piaotia chapter has no Chinese story paragraphs');
  const navigation = (label) => {
    const toplink = html.match(/<div\b[^>]*\bclass=["']toplink["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
    const href = toplink.match(new RegExp(`<a\\b[^>]*\\bhref=["']([^"']+)["'][^>]*>\\s*${label}`, 'i'))?.[1];
    const target = href ? resolveChapterLink(href, ids.normalizedUrl) : null;
    return target && target !== ids.normalizedUrl ? target : null;
  };
  return { site: SITE, ...ids, sourceUrl: ids.normalizedUrl, title, paragraphs, previousSourceUrl: navigation('上一章'), nextSourceUrl: navigation('下一章') };
}

function decodeBody(buffer, contentType) {
  const declared = /charset=([\w-]+)/i.exec(contentType ?? '')?.[1]?.toLowerCase();
  // Pages are GBK unless the server says otherwise; gb2312 and gbk both decode as gb18030's subset.
  return new TextDecoder(declared && /utf-?8/.test(declared) ? 'utf-8' : 'gbk').decode(buffer);
}

export function createPiaotiaAdapter({ fetch, timeoutMs = DEFAULT_TIMEOUT_MS, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, maxCatalogEntries = DEFAULT_MAX_CATALOG_ENTRIES, minIntervalMs = DEFAULT_MIN_INTERVAL_MS, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (!Number.isSafeInteger(maxCatalogEntries) || maxCatalogEntries < 1) throw new ValidationError('Piaotia catalog limit must be a positive integer');
  let queue = Promise.resolve();
  let lastRequestAt = 0;

  // Requests run one at a time with a gap between them, whoever asks.
  function spaced(action) {
    const run = queue.then(async () => {
      const gap = lastRequestAt + minIntervalMs - Date.now();
      if (gap > 0) await wait(gap);
      try {
        return await action();
      } finally {
        lastRequestAt = Date.now();
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  async function fetchHtml(normalizedUrl, canonicalizeRedirect) {
    let currentUrl = normalizedUrl;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let response;
        try {
          response = await fetch(currentUrl, { headers: REQUEST_HEADERS, redirect: 'manual', signal: controller.signal });
        } catch (error) {
          throw new SourceFetchError('Piaotia source request failed', { cause: error });
        }
        if (REDIRECT_STATUSES.has(response?.status)) {
          let redirectedUrl = null;
          try { redirectedUrl = canonicalizeRedirect(new URL(response.headers?.get?.('location'), currentUrl).href); } catch { redirectedUrl = null; }
          if (!redirectedUrl || redirects === MAX_REDIRECTS) throw new SourceFetchError('Piaotia source redirect was rejected');
          currentUrl = redirectedUrl;
          continue;
        }
        if (!response?.ok) throw new SourceFetchError('Piaotia source returned an unsuccessful response');
        const contentType = response.headers?.get?.('content-type') ?? '';
        if (!contentType.toLowerCase().includes('text/html')) throw new SourceFetchError('Piaotia source returned non-HTML content');
        try {
          const buffer = await response.arrayBuffer();
          if (controller.signal.aborted || buffer.byteLength > maxBodyBytes) throw new Error('source response exceeds body limit');
          return decodeBody(buffer, contentType);
        } catch (error) {
          throw new SourceFetchError('Piaotia source response could not be read', { cause: error });
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new SourceFetchError('Piaotia source redirect limit was reached');
  }

  async function fetchCatalog(bookUrl) {
    const canonicalBookUrl = canonicalizePiaotiaBookUrl(bookUrl);
    if (!canonicalBookUrl) throw new ValidationError('unsupported Piaotia book URL');
    const indexUrl = `${canonicalBookUrl}index.html`;
    const html = await spaced(() => fetchHtml(indexUrl, (target) => [canonicalBookUrl, indexUrl].includes(target) ? target : null));
    try {
      return parsePiaotiaCatalogHtml(html, canonicalBookUrl, maxCatalogEntries);
    } catch (error) {
      throw new SourceFetchError('Piaotia source catalog could not be parsed', { cause: error });
    }
  }

  return {
    site: SITE,
    canonicalize: canonicalizePiaotiaUrl,
    supports(sourceUrl) { return canonicalizePiaotiaUrl(sourceUrl) !== null; },
    supportsCatalog(bookUrl) { return canonicalizePiaotiaBookUrl(bookUrl) !== null; },
    async fetchChapter(sourceUrl) {
      const normalizedUrl = canonicalizePiaotiaUrl(sourceUrl);
      if (!normalizedUrl) throw new ValidationError('unsupported Piaotia chapter URL');
      const html = await spaced(() => fetchHtml(normalizedUrl, canonicalizePiaotiaUrl));
      try {
        return parsePiaotiaChapterHtml(html, normalizedUrl);
      } catch (error) {
        throw new SourceFetchError('Piaotia source content could not be parsed', { cause: error });
      }
    },
    fetchCatalog
  };
}
