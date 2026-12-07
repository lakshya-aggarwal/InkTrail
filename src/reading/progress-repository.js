import { NotFoundError, ValidationError } from '../domain/errors.js';

function requireId(value, name) {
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

function requireObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('input must be an object');
  }
  return value;
}

function toProgress(row) {
  return {
    novelId: row.novel_id,
    chapterNumber: row.chapter_number,
    ...(row.source_paragraph === null ? {} : { sourceParagraph: row.source_paragraph }),
    updatedAt: row.updated_at
  };
}

export function createProgressRepository(database, clock) {
  const novelExists = database.prepare('select 1 from novels where id = ?');
  const chapterByNumber = database.prepare('select id from chapters where novel_id = ? and chapter_number = ?');
  const saveProgress = database.prepare(`
    insert into reading_progress (novel_id, chapter_number, chapter_id, source_paragraph, updated_at)
    values (@novelId, @chapterNumber, @chapterId, @sourceParagraph, @updatedAt)
    on conflict(novel_id) do update set chapter_number = excluded.chapter_number, chapter_id = excluded.chapter_id,
      source_paragraph = excluded.source_paragraph, updated_at = excluded.updated_at
  `);
  const markRead = database.prepare('insert or ignore into chapter_read_state (novel_id, chapter_id, read_at) values (?, ?, ?)');
  // Stepping to the next chapter finishes the saved one, even if the end-of-chapter timer never fired.
  const markPrevious = database.prepare(`
    insert or ignore into chapter_read_state (novel_id, chapter_id, read_at)
    select p.novel_id, p.chapter_id, @updatedAt from reading_progress p
    where p.novel_id = @novelId and p.chapter_id is not null
      and @chapterNumber = (select min(chapter_number) from chapters where novel_id = @novelId
        and chapter_number > (select chapter_number from chapters where id = p.chapter_id))
  `);
  const markOpened = database.prepare(`
    update library_entries set last_opened_at = @updatedAt, started_at = coalesce(started_at, @updatedAt),
      status = case when status = 'plan_to_read' then 'reading' else status end
    where novel_id = @novelId
  `);
  // The chapter id is the anchor; the stored number is only a fallback for rows without one.
  const progressForNovel = database.prepare(`
    select reading_progress.novel_id, coalesce(chapters.chapter_number, reading_progress.chapter_number) as chapter_number,
      reading_progress.source_paragraph, reading_progress.updated_at
    from reading_progress left join chapters on chapters.id = reading_progress.chapter_id
    where reading_progress.novel_id = ?
  `);

  function requireNovel(novelId) {
    const id = requireId(novelId, 'novelId');
    if (!novelExists.get(id)) {
      throw new NotFoundError('novel not found');
    }
    return id;
  }

  return {
    setReadingProgress(input) {
      const { novelId, chapterNumber, sourceParagraph = null, completed = false } = requireObject(input);
      const progress = {
        novelId: requireNovel(novelId),
        chapterNumber: requireChapterNumber(chapterNumber),
        updatedAt: clock().toISOString()
      };
      if (sourceParagraph !== null && (!Number.isSafeInteger(sourceParagraph) || sourceParagraph < 0)) {
        throw new ValidationError('sourceParagraph must be a non-negative integer');
      }
      if (typeof completed !== 'boolean') throw new ValidationError('completed must be a boolean');
      const chapter = chapterByNumber.get(progress.novelId, progress.chapterNumber);
      if (!chapter) {
        throw new NotFoundError('chapter not found');
      }
      markPrevious.run(progress);
      saveProgress.run({ ...progress, chapterId: chapter.id, sourceParagraph });
      if (completed) markRead.run(progress.novelId, chapter.id, progress.updatedAt);
      markOpened.run({ novelId: progress.novelId, updatedAt: progress.updatedAt });
      return sourceParagraph === null ? progress : { ...progress, sourceParagraph };
    },

    getReadingProgress(novelId) {
      const row = progressForNovel.get(requireNovel(novelId));
      return row ? toProgress(row) : null;
    }
  };
}
