import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '../domain/errors.js';
import { titleChapterNumber } from '../sources/chapter-number.js';

function requireObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('input must be an object');
  }
  return value;
}

function requireId(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${name} is required`);
  }
  return value;
}

function requireText(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${name} is required`);
  }
  return value;
}

function requireChapterNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError('chapterNumber must be a positive integer');
  }
  return value;
}

function sourceUrl(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !URL.canParse(value)) {
    throw new ValidationError('sourceUrl must be an absolute URL');
  }
  return value;
}

function toChapter(row) {
  return {
    id: row.id,
    novelId: row.novel_id,
    chapterNumber: row.chapter_number,
    title: row.title,
    originalText: row.original_text,
    sourceUrl: row.source_url,
    hasSourceProvenance: Boolean(row.has_source_provenance),
    createdAt: row.created_at
  };
}

function toRevision(row) {
  return {
    id: row.id,
    chapterId: row.chapter_id,
    revision: row.revision,
    translatedText: row.translated_text,
    provider: row.provider,
    model: row.model,
    createdAt: row.created_at
  };
}

export function createChapterRepository(database, clock) {
  const novelExists = database.prepare('select 1 from novels where id = ?');
  const chapterByNovelAndNumber = database.prepare(`
    select id, novel_id, chapter_number, title, original_text, source_url, created_at
      , exists (select 1 from chapter_sources where chapter_sources.chapter_id = chapters.id) as has_source_provenance
    from chapters where novel_id = ? and chapter_number = ?
  `);
  const sourcedChapterByNovelAndNumber = database.prepare(`
    select chapters.id, chapters.novel_id, chapters.chapter_number, chapters.title,
      chapters.original_text, chapters.source_url, chapters.created_at, true as has_source_provenance
    from chapters
    where chapters.novel_id = ? and chapters.chapter_number = ?
      and exists (select 1 from chapter_sources where chapter_sources.chapter_id = chapters.id)
  `);
  const chapterBeforeNumber = database.prepare('select id, original_text from chapters where novel_id = ? and chapter_number = ?');
  const chapterById = database.prepare('select 1 from chapters where id = ?');
  const insertChapter = database.prepare(`
    insert into chapters (id, novel_id, chapter_number, title, original_text, source_url, created_at)
    values (@id, @novelId, @chapterNumber, @title, @originalText, @sourceUrl, @createdAt)
  `);
  const nextRevision = database.prepare('select coalesce(max(revision), 0) + 1 as revision from translation_revisions where chapter_id = ?');
  const insertRevision = database.prepare(`
    insert into translation_revisions (id, chapter_id, revision, translated_text, provider, model, created_at)
    values (@id, @chapterId, @revision, @translatedText, @provider, @model, @createdAt)
  `);
  // Legacy-import fields live in migration 022, so these statements are prepared on first use only.
  let insertRevisionWithLegacyFields;
  let latestRevisionDetail;
  const revisionsForChapter = database.prepare(`
    select id, chapter_id, revision, translated_text, provider, model, created_at
    from translation_revisions where chapter_id = ? order by revision
  `);
  const latestRevision = database.prepare(`
    select id, chapter_id, revision, translated_text, provider, model, created_at
    from translation_revisions where chapter_id = ? order by revision desc limit 1
  `);
  const firstChapter = database.prepare('select min(chapter_number) as number from chapters where novel_id = ?');
  const previousChapter = database.prepare('select chapter_number from chapters where novel_id = ? and chapter_number < ? order by chapter_number desc limit 1');
  const nextChapter = database.prepare('select chapter_number from chapters where novel_id = ? and chapter_number > ? order by chapter_number limit 1');

  const titledChapters = `
    select chapter_number, chapters.title as original_title, coalesce((
      select translated_title from translation_revisions
      where chapter_id = chapters.id and translated_title is not null order by revision desc limit 1
    ), chapters.title) as title
    from chapters where novel_id = ?
  `;
  // Prepared on first use: a repository built over an older schema, then migrated, has no translated_title yet.
  let titleStatements;
  const titled = () => titleStatements ??= {
    byTitle: database.prepare(`
      select chapter_number, title from (${titledChapters})
      where title like ? escape '\\' or original_title like ? escape '\\'
      order by chapter_number limit ?
    `),
    all: database.prepare(`${titledChapters} order by chapter_number`)
  };
  const titleNumber = (row) => Number(/^chapter\s+(\d+)\b/i.exec(row.title)?.[1]) || titleChapterNumber(row.original_title);

  function getSourcedChapter(novelId, chapterNumber) {
    const id = requireId(novelId, 'novelId');
    const number = requireChapterNumber(chapterNumber);
    if (!novelExists.get(id)) {
      throw new NotFoundError('novel not found');
    }
    const chapter = sourcedChapterByNovelAndNumber.get(id, number);
    if (!chapter) {
      throw new NotFoundError('sourced chapter not found');
    }
    return toChapter(chapter);
  }

  return {
    firstChapterNumber: (novelId) => firstChapter.get(novelId).number,

    recordChapter(input) {
      const { novelId, chapterNumber, title, originalText, sourceUrl: inputSourceUrl } = requireObject(input);
      requireId(novelId, 'novelId');
      requireChapterNumber(chapterNumber);
      requireText(title, 'title');
      requireText(originalText, 'originalText');
      const normalizedSourceUrl = sourceUrl(inputSourceUrl);

      if (!novelExists.get(novelId)) {
        throw new NotFoundError('novel not found');
      }
      if (chapterByNovelAndNumber.get(novelId, chapterNumber)) {
        throw new ConflictError('chapter number already exists for novel');
      }

      const chapter = {
        id: randomUUID(),
        novelId,
        chapterNumber,
        title: title.trim(),
        originalText,
        sourceUrl: normalizedSourceUrl,
        createdAt: clock().toISOString()
      };
      insertChapter.run(chapter);
      return chapter;
    },

    addTranslationRevision(input) {
      const { chapterId, translatedText, provider, model, translatedTitle = null, meta = null } = requireObject(input);
      requireId(chapterId, 'chapterId');
      requireText(translatedText, 'translatedText');
      requireText(provider, 'provider');
      requireText(model, 'model');

      if (!chapterById.get(chapterId)) {
        throw new NotFoundError('chapter not found');
      }

      const revision = {
        id: randomUUID(),
        chapterId,
        revision: nextRevision.get(chapterId).revision,
        translatedText,
        provider: provider.trim(),
        model: model.trim(),
        createdAt: clock().toISOString()
      };
      if (translatedTitle !== null || meta !== null) {
        insertRevisionWithLegacyFields ??= database.prepare(`
          insert into translation_revisions (id, chapter_id, revision, translated_text, provider, model, created_at, translated_title, meta_json)
          values (@id, @chapterId, @revision, @translatedText, @provider, @model, @createdAt, @translatedTitle, @metaJson)
        `);
        insertRevisionWithLegacyFields.run({
          ...revision,
          translatedTitle: typeof translatedTitle === 'string' && translatedTitle.trim() ? translatedTitle.trim() : null,
          metaJson: JSON.stringify(requireObject(meta ?? {}))
        });
        return { ...revision, translatedTitle, meta: meta ?? {} };
      }
      insertRevision.run(revision);
      return revision;
    },

    // True when some revision of the chapter came from this model with this prompt version, so a rerun can skip it.
    // A failed attempt stores nothing, so it is tried again.
    hasRevisionFor(chapterId, model, promptVersion) {
      const id = requireId(chapterId, 'chapterId');
      return database.prepare("select 1 from translation_revisions where chapter_id = ? and model = ? and json_extract(meta_json, '$.promptVersion') = ? limit 1").get(id, requireText(model, 'model'), requireText(promptVersion, 'promptVersion')) !== undefined;
    },

    // The newest revision with the fields the plain reader shape leaves out; null when the chapter has none.
    getLatestRevisionDetail(chapterId) {
      const id = requireId(chapterId, 'chapterId');
      latestRevisionDetail ??= database.prepare(`
        select id, revision, translated_text, translated_title, meta_json, provider, model
        from translation_revisions where chapter_id = ? order by revision desc limit 1
      `);
      const row = latestRevisionDetail.get(id);
      return row ? {
        id: row.id,
        revision: row.revision,
        translatedText: row.translated_text,
        translatedTitle: row.translated_title,
        meta: JSON.parse(row.meta_json),
        provider: row.provider,
        model: row.model
      } : null;
    },

    listTranslationRevisions(chapterId) {
      const id = requireId(chapterId, 'chapterId');
      if (!chapterById.get(id)) {
        throw new NotFoundError('chapter not found');
      }
      return revisionsForChapter.all(id).map(toRevision);
    },

    getReaderChapter(novelId, chapterNumber) {
      const id = requireId(novelId, 'novelId');
      const number = requireChapterNumber(chapterNumber);
      if (!novelExists.get(id)) {
        throw new NotFoundError('novel not found');
      }

      const chapter = chapterByNovelAndNumber.get(id, number);
      if (!chapter) {
        throw new NotFoundError('chapter not found');
      }
      const revision = latestRevision.get(chapter.id);
      const previous = previousChapter.get(id, number);
      const next = nextChapter.get(id, number);
      return {
        ...toChapter(chapter),
        translationRevisionId: revision?.id ?? null,
        translatedText: revision?.translated_text ?? null,
        provider: revision?.provider ?? null,
        model: revision?.model ?? null,
        revision: revision?.revision ?? null,
        previousChapterNumber: previous?.chapter_number ?? null,
        nextChapterNumber: next?.chapter_number ?? null
      };
    },

    getSourcedChapter,

    // Chapters whose English or original title contains the query, in reading order, for jumping to one.
    findChapters(novelId, { query = '', limit = 20 } = {}) {
      const id = requireId(novelId, 'novelId');
      if (typeof query !== 'string' || query.length > 200) throw new ValidationError('q must be at most 200 characters');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new ValidationError('limit must be an integer from 1 to 50');
      if (!novelExists.get(id)) throw new NotFoundError('novel not found');
      const text = query.trim();
      const toItem = (row) => ({ chapterNumber: row.chapter_number, title: row.title });
      // A bare number is the number in the chapter's own title, as a reader sees it; failing that, its position.
      if (/^\d+$/.test(text)) {
        const rows = titled().all.all(id);
        const numbered = rows.filter((row) => titleNumber(row) === Number(text));
        return (numbered.length > 0 ? numbered : rows.filter((row) => row.chapter_number === Number(text))).slice(0, limit).map(toItem);
      }
      const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
      return titled().byTitle.all(id, pattern, pattern, limit).map(toItem);
    },

    // Chapter N-1 of a novel, or null when the novel has none.
    previousChapter(novelId, chapterNumber) {
      const row = chapterBeforeNumber.get(requireId(novelId, 'novelId'), requireChapterNumber(chapterNumber) - 1);
      return row ? { id: row.id, originalText: row.original_text } : null;
    }
  };
}
