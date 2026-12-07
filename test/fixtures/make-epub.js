import { strToU8, zipSync } from 'fflate';

// A tiny EPUB in the shape of a web-novel export: a contents page, then one file per chapter.
export function makeEpub({ title = 'Fixture Book', chapters, language = 'en' }) {
  const pages = [
    ['toc', '<h1>Table of Contents</h1><p>Chapters</p>'],
    ...chapters.map(([heading, ...paragraphs], index) => [`c${index}`, `<h1>${heading}</h1><p>${heading}</p>${paragraphs.map((text) => `<p>${text}</p>`).join('')}`])
  ];
  return Buffer.from(zipSync({
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'),
    'OEBPS/content.opf': strToU8(`<package><metadata><dc:title>${title}</dc:title><dc:language>${language}</dc:language><dc:creator>An Author</dc:creator><dc:description>&lt;p&gt;A story.&lt;/p&gt;</dc:description><dc:subject>Martial Arts</dc:subject><meta name="cover" content="img"/></metadata><manifest><item href="cover.png" id="img" media-type="image/png"/>${pages.map(([id]) => `<item id="${id}" href="Text/${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${pages.map(([id]) => `<itemref idref="${id}"/>`).join('')}</spine></package>`),
    'OEBPS/cover.png': strToU8('png'),
    ...Object.fromEntries(pages.map(([id, body]) => [`OEBPS/Text/${id}.xhtml`, strToU8(`<html><head><title>x</title></head><body>${body}</body></html>`)]))
  }));
}
