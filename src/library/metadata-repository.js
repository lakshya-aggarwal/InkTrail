import { randomUUID } from 'node:crypto';
import { NotFoundError, ValidationError } from '../domain/errors.js';

export const EDITABLE_FIELDS = ['title_en', 'title_original', 'author', 'status', 'summary_en', 'summary_original'];
const MAX_FIELD = 500;
const MAX_SUMMARY = 8_000;
const MAX_TAG = 60;
const MAX_TAGS = 40;

// A hand edit (locked) beats any fetch; otherwise the newest fetch wins.
export const WINNER_ORDER = 'locked desc, fetched_at desc';

function tagName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_TAG) throw new ValidationError(`each tag must be 1 to ${MAX_TAG} characters`);
  return value.trim();
}

export function createMetadataRepository(database, clock) {
  const novel = database.prepare('select n.id, e.tags_locked from novels n left join library_entries e on e.novel_id = n.id where n.id = ?');
  const rows = database.prepare(`select field, value, source, locked from novel_metadata where novel_id = ? order by ${WINNER_ORDER}`);
  const sourceRows = database.prepare('select site, normalized_url as url from novel_sources where novel_id = ? order by selected_at desc, id');
  const novelTags = database.prepare('select t.name from novel_tags nt join tags t on t.id = nt.tag_id where nt.novel_id = ? order by t.name');
  const unmapped = database.prepare('select alias from unmapped_tags where novel_id = ? and dismissed = 0 order by alias');
  const hasCover = database.prepare('select source_url from novel_covers where novel_id = ?');
  const coverImage = database.prepare('select content_type, image from novel_covers where novel_id = ?');
  const lastFetch = database.prepare('select max(fetched_at) as at from novel_metadata where novel_id = ? and source = ?');
  const valueFrom = database.prepare('select value from novel_metadata where novel_id = ? and field = ? and source = ?');
  const upsert = database.prepare(`
    insert into novel_metadata (novel_id, field, value, source, fetched_at, locked) values (?, ?, ?, ?, ?, ?)
    on conflict (novel_id, field, source) do update set value = excluded.value, fetched_at = excluded.fetched_at
    where novel_metadata.locked = 0 or excluded.locked = 1
  `);
  const remove = database.prepare('delete from novel_metadata where novel_id = ? and field = ? and source = ?');
  const saveCover = database.prepare(`
    insert into novel_covers (novel_id, content_type, image, source_url, fetched_at) values (?, ?, ?, ?, ?)
    on conflict (novel_id) do update set content_type = excluded.content_type, image = excluded.image, source_url = excluded.source_url, fetched_at = excluded.fetched_at
  `);
  const findTag = database.prepare(`
    select id from tags where lower(name) = lower(@text)
    union all select tag_id from tag_aliases where lower(alias) = lower(@text) limit 1
  `);
  const insertTag = database.prepare("insert into tags (id, name, kind, created_at) values (?, ?, 'tag', ?)");
  const insertAlias = database.prepare('insert or ignore into tag_aliases (alias, tag_id) values (?, ?)');
  const addNovelTag = database.prepare('insert or ignore into novel_tags (novel_id, tag_id, source, created_at) values (?, ?, ?, ?)');
  const clearNovelTags = database.prepare('delete from novel_tags where novel_id = ?');
  const lockTags = database.prepare('update library_entries set tags_locked = ? where novel_id = ?');
  const addUnmapped = database.prepare('insert or ignore into unmapped_tags (novel_id, alias, source, created_at) values (?, ?, ?, ?)');
  const clearUnmapped = database.prepare('delete from unmapped_tags where novel_id = ?');
  const unmappedAlias = database.prepare('select 1 from unmapped_tags where novel_id = ? and alias = ?');
  const dismiss = database.prepare('update unmapped_tags set dismissed = 1 where novel_id = ? and alias = ?');
  const novelsWaiting = database.prepare('select novel_id, source, dismissed from unmapped_tags where alias = ?');
  const dropAlias = database.prepare('delete from unmapped_tags where alias = ?');

  const now = () => clock().toISOString();

  function requireNovel(novelId) {
    const row = novel.get(novelId);
    if (!row) throw new NotFoundError('novel not found');
    return row;
  }

  function ensureTag(text) {
    const found = findTag.get({ text });
    if (found) return found.id;
    const id = randomUUID();
    insertTag.run(id, text, now());
    return id;
  }

  function transaction(action) {
    database.exec('begin immediate');
    try {
      action();
      database.exec('commit');
    } catch (error) {
      database.exec('rollback');
      throw error;
    }
  }

  return {
    get(novelId) {
      const { tags_locked: tagsLocked } = requireNovel(novelId);
      const fields = {};
      for (const row of rows.all(novelId)) fields[row.field] ??= { value: row.value, source: row.source, locked: row.locked === 1 };
      return {
        novelId,
        fields,
        tags: novelTags.all(novelId).map((row) => row.name),
        tagsLocked: tagsLocked === 1,
        unmappedTags: unmapped.all(novelId).map((row) => row.alias),
        hasCover: hasCover.get(novelId) !== undefined
      };
    },

    listSources(novelId) {
      requireNovel(novelId);
      return sourceRows.all(novelId);
    },

    lastFetchedAt: (novelId, source) => lastFetch.get(novelId, source).at,
    coverSourceUrl: (novelId) => hasCover.get(novelId)?.source_url ?? null,

    getCover(novelId) {
      const row = coverImage.get(novelId);
      if (!row) throw new NotFoundError('cover not found');
      return { contentType: row.content_type, image: row.image };
    },

    saveFetched(novelId, source, { fields, tags }, { createTags = false } = {}) {
      const { tags_locked: tagsLocked } = requireNovel(novelId);
      transaction(() => {
        const before = valueFrom.get(novelId, 'summary_original', source)?.value;
        // A changed synopsis makes the old machine translation wrong.
        if (fields.summary_original && before !== undefined && before !== fields.summary_original) remove.run(novelId, 'summary_en', 'llm-translation');
        const at = now();
        for (const [field, value] of Object.entries(fields)) if (value) upsert.run(novelId, field, value, source, at, 0);
        if (tagsLocked === 1) return;
        for (const alias of tags) {
          const found = findTag.get({ text: alias });
          if (found) addNovelTag.run(novelId, found.id, source, at);
          // English subjects are usable as they are; only other spellings need review.
          else if (createTags && !/\p{Script=Han}/u.test(alias)) addNovelTag.run(novelId, ensureTag(alias), source, at);
          else addUnmapped.run(novelId, alias, source, at);
        }
      });
    },

    saveMachineSummary(novelId, summary) {
      upsert.run(novelId, 'summary_en', summary, 'llm-translation', now(), 0);
    },

    saveCover(novelId, { contentType, image, sourceUrl }) {
      saveCover.run(novelId, contentType, image, sourceUrl, now());
    },

    // fields: value locks it as yours, null or '' drops your edit and shows the fetched value again.
    edit(novelId, { fields = {}, tags } = {}) {
      requireNovel(novelId);
      if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) throw new ValidationError('fields must be an object');
      for (const [field, value] of Object.entries(fields)) {
        if (!EDITABLE_FIELDS.includes(field)) throw new ValidationError(`${field} cannot be edited`);
        const limit = field.startsWith('summary') ? MAX_SUMMARY : MAX_FIELD;
        if (value !== null && (typeof value !== 'string' || value.length > limit)) throw new ValidationError(`${field} must be text of at most ${limit} characters`);
      }
      if (tags !== undefined && (!Array.isArray(tags) || tags.length > MAX_TAGS)) throw new ValidationError(`tags must be a list of at most ${MAX_TAGS}`);
      const names = tags?.map(tagName);
      transaction(() => {
        for (const [field, value] of Object.entries(fields)) {
          if (value?.trim()) upsert.run(novelId, field, value.trim(), 'manual', now(), 1);
          else remove.run(novelId, field, 'manual');
        }
        if (!names) return;
        clearNovelTags.run(novelId);
        clearUnmapped.run(novelId);
        for (const name of names) addNovelTag.run(novelId, ensureTag(name), 'manual', now());
        // An emptied list hands the tags back to the source.
        lockTags.run(names.length > 0 ? 1 : 0, novelId);
      });
    },

    // Maps an unknown site spelling onto a tag for every novel waiting on it; a null tag dismisses it here.
    resolveUnmapped(novelId, { alias, tag }) {
      requireNovel(novelId);
      if (typeof alias !== 'string' || !unmappedAlias.get(novelId, alias)) throw new NotFoundError('tag to review not found');
      if (tag === null) {
        dismiss.run(novelId, alias);
        return;
      }
      const name = tagName(tag);
      transaction(() => {
        const tagId = ensureTag(name);
        insertAlias.run(alias, tagId);
        for (const row of novelsWaiting.all(alias)) {
          if (row.novel_id === novelId || row.dismissed === 0) addNovelTag.run(row.novel_id, tagId, row.source, now());
        }
        dropAlias.run(alias);
      });
    }
  };
}
