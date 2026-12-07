import { posix } from 'node:path';
import { unzipSync } from 'fflate';
import { ValidationError } from '../domain/errors.js';

const MAX_TEXT_ENTRY_BYTES = 5_000_000;
const MAX_IMAGE_BYTES = 2_000_000;
const MAX_UNPACKED_BYTES = 300_000_000;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };

const decode = (value) => value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
  if (key[0] !== '#') return ENTITIES[key.toLowerCase()] ?? entity;
  const code = key[1].toLowerCase() === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
});

const lines = (html) => decode(html
  .replace(/\s+/g, ' ')
  .replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|div|li|h[1-6]|tr|blockquote|section)\s*>/gi, '\n')
  .replace(/<[^>]*>/g, ''))
  .split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((match) => [match[1].toLowerCase(), decode(match[2] ?? match[3])]));
}

// One spine document: its heading and the paragraphs under it.
export function parseEpubPage(xhtml) {
  const visible = xhtml.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg|nav)\b[\s\S]*?<\/\1\s*>/gi, '');
  const body = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(visible)?.[1] ?? visible;
  const heading = /<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1\s*>/i.exec(body);
  const documentTitle = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(visible)?.[1];
  const title = lines(heading?.[2] ?? documentTitle ?? '').join(' ');
  const paragraphs = lines(heading ? body.replace(heading[0], '') : body);
  // Some books repeat the heading as the first paragraph.
  while (paragraphs[0] === title) paragraphs.shift();
  return { title, paragraphs };
}

export function chapterNumberFrom(title) {
  // Translators mark some real chapters "Bonus Chapter N" or "Temp - Chapter N".
  const number = Number(/^\s*(?:(?:bonus|extra|temp)\b[\s:\p{Pd}]*)?(?:chapter|ch\.?)\s*(\d+)/iu.exec(title)?.[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function readEpub(buffer) {
  let unpacked = 0;
  let files;
  try {
    files = unzipSync(buffer, {
      filter({ name, originalSize }) {
        const text = /\.(?:xml|opf|x?html?|htm)$/i.test(name);
        const image = /\.(?:jpe?g|png|webp)$/i.test(name);
        if (!(text && originalSize <= MAX_TEXT_ENTRY_BYTES) && !(image && originalSize <= MAX_IMAGE_BYTES)) return false;
        unpacked += originalSize;
        if (unpacked > MAX_UNPACKED_BYTES) throw new ValidationError('EPUB is too large when unpacked');
        return true;
      }
    });
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('file is not a readable EPUB');
  }
  const text = (name) => files[name] ? new TextDecoder().decode(files[name]) : null;
  const opfPath = /full-path\s*=\s*["']([^"']+)["']/.exec(text('META-INF/container.xml') ?? '')?.[1];
  const opf = opfPath ? text(opfPath) : null;
  if (!opf) throw new ValidationError('file is not a readable EPUB');

  const resolve = (href) => {
    let path = href.split('#')[0];
    try { path = decodeURIComponent(path); } catch { /* keep the raw name */ }
    return posix.normalize(posix.join(posix.dirname(opfPath), path));
  };
  const dc = (name) => [...opf.matchAll(new RegExp(`<dc:${name}\\b[^>]*>([\\s\\S]*?)</dc:${name}\\s*>`, 'gi'))]
    .map((match) => decode(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim()).filter(Boolean);
  const items = new Map([...opf.matchAll(/<(?:opf:)?item\b[^>]*>/gi)].map((match) => attributes(match[0])).map((item) => [item.id, item]));
  const spine = [...opf.matchAll(/<(?:opf:)?itemref\b[^>]*>/gi)].map((match) => items.get(attributes(match[0]).idref)).filter(Boolean);

  const pages = spine.map((item) => text(resolve(item.href ?? ''))).filter((page) => page !== null).map(parseEpubPage).filter((page) => page.paragraphs.length > 0);
  const numbered = pages.map((page) => ({ ...page, number: chapterNumberFrom(page.title) }));
  // A web novel numbers its headings; an ordinary book does not, and is numbered by reading order.
  const useHeadings = numbered.filter((page) => page.number).length * 2 >= numbered.length;
  const chapters = (useHeadings ? numbered.filter((page) => page.number) : numbered.map((page, index) => ({ ...page, number: index + 1 })))
    .map(({ number, title, paragraphs }) => ({ number, title: title || `Chapter ${number}`, text: paragraphs.join('\n\n') }));
  if (chapters.length === 0) throw new ValidationError('EPUB has no readable chapters');

  const coverId = [...opf.matchAll(/<meta\b[^>]*>/gi)].map((match) => attributes(match[0])).find((meta) => meta.name === 'cover')?.content;
  const coverItem = [...items.values()].find((item) => item.properties?.split(' ').includes('cover-image')) ?? items.get(coverId);
  const coverBytes = coverItem && IMAGE_TYPES.includes(coverItem['media-type']) ? files[resolve(coverItem.href)] : undefined;

  return {
    title: dc('title')[0] ?? 'Untitled book',
    language: (dc('language')[0] ?? 'en').toLowerCase().split('-')[0],
    author: dc('creator').join(', '),
    summary: lines(dc('description')[0] ?? '').join('\n\n'),
    subjects: dc('subject'),
    cover: coverBytes ? { contentType: coverItem['media-type'], image: Buffer.from(coverBytes) } : null,
    skippedPages: useHeadings ? numbered.filter((page) => !page.number).map((page) => page.title || '(untitled page)') : [],
    chapters
  };
}
