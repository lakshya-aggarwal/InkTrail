import { ValidationError } from '../domain/errors.js';

export class InvalidJsonError extends Error {
  constructor() {
    super('Malformed JSON body');
  }
}

export class UnsupportedMediaTypeError extends Error {
  constructor(expected = 'application/json') {
    super(`Expected ${expected}`);
  }
}

const MAX_EPUB_BYTES = 100_000_000;

// The non-simple content type also keeps other websites from posting files here without a preflight.
export async function readEpubBody(request) {
  if (!/^application\/epub\+zip(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw new UnsupportedMediaTypeError('application/epub+zip');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MAX_EPUB_BYTES) chunks.push(chunk);
  }
  if (size > MAX_EPUB_BYTES) throw new ValidationError('EPUB file is larger than 100 MB');
  return Buffer.concat(chunks);
}

export async function readJson(request) {
  const contentType = request.headers['content-type'];
  if (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new UnsupportedMediaTypeError();
  }

  const body = await Array.fromAsync(request).then((chunks) => Buffer.concat(chunks).toString());
  try {
    return JSON.parse(body);
  } catch {
    throw new InvalidJsonError();
  }
}

export function writeJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}
