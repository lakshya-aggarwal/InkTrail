import { ConflictError } from '../domain/errors.js';
import { readTranslationProfile } from '../translation/chunking.js';

const CHARACTER_FIELDS = ['name', 'cultivationLevel', 'sectAffiliation', 'relationshipToProtagonist'];
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function text(value, field) {
  if (typeof value !== 'string') throw new Error(`novel context is missing ${field}`);
  return value.trim();
}

// Ported from the legacy reader's novel-context.js. Characters without a name are dropped.
export function validateNovelContext(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.characters)) throw new Error('novel context response is invalid');
  return {
    characters: value.characters
      .map((character) => Object.fromEntries(CHARACTER_FIELDS.map((field) => [field, text(character?.[field], field)])))
      .filter((character) => character.name),
    location: text(value.location, 'location')
  };
}

export function contextCjkFields(context) {
  const fields = context.characters.flatMap((character, index) => CHARACTER_FIELDS
    .filter((field) => CJK.test(character[field]))
    .map((field) => ({ id: `character-${index}-${field}`, text: character[field] })));
  return CJK.test(context.location) ? [...fields, { id: 'location', text: context.location }] : fields;
}

// A detail the model still could not put into English is left out, never shown in Chinese.
export function applyContextTranslations(context, translations) {
  const result = { characters: context.characters.map((character) => ({ ...character })), location: context.location };
  for (const { id, translation } of translations) {
    const [, index, field] = /^character-(\d+)-([a-zA-Z]+)$/.exec(id) ?? [];
    if (field && result.characters[index] && CHARACTER_FIELDS.includes(field)) result.characters[index][field] = String(translation).trim();
    else if (id === 'location') result.location = String(translation).trim();
  }
  for (const character of result.characters) {
    for (const field of CHARACTER_FIELDS.slice(1)) if (CJK.test(character[field])) character[field] = '';
  }
  return {
    characters: result.characters.filter((character) => character.name && !CJK.test(character.name)),
    location: CJK.test(result.location) ? '' : result.location
  };
}

// A later chapter's fact replaces an earlier one; an empty fact keeps the earlier one.
export function mergeCharacterMemory(memory, characters) {
  const merged = new Map(memory.map((character) => [character.name.toLocaleLowerCase(), character]));
  for (const character of characters) {
    const key = character.name.toLocaleLowerCase();
    const previous = merged.get(key) ?? {};
    merged.set(key, Object.fromEntries(CHARACTER_FIELDS.map((field) => [field, character[field] || previous[field] || ''])));
  }
  return [...merged.values()];
}

export function charactersInChapter(memory, chapter) {
  const chapterText = chapter.paragraphs.map((paragraph) => `${paragraph.source} ${paragraph.translation}`).join('\n').toLocaleLowerCase();
  // Whole words only: the legacy substring match sent "Du" with every chapter saying "during".
  return memory.filter((character) => new RegExp(`(?<![\\p{L}\\p{N}])${character.name.toLocaleLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(chapterText));
}

// isIdle says whether translations are running: a context build waits for them, so read-ahead never queues behind it
// in Ollama and runs out of time.
export function createNovelContextService({ database, repositories, provider, clock = () => new Date(), isIdle = () => true, idlePollMs = 1_000 }) {
  const stored = database.prepare('select * from chapter_contexts where chapter_id = ?');
  const priorContext = database.prepare(`
    select chapter_contexts.context_json, chapters.chapter_number from chapter_contexts
    join chapters on chapters.id = chapter_contexts.chapter_id
    where chapters.novel_id = ? and chapters.chapter_number < ?
    order by chapters.chapter_number desc limit 1
  `);
  const memoryRow = database.prepare('select chapter_number, memory_json from novel_context_memory where novel_id = ?');
  const saveContext = database.prepare(`
    insert into chapter_contexts (chapter_id, translation_revision_id, context_json, prior_chapter_number, generator, created_at)
    values (?, ?, ?, ?, ?, ?)
    on conflict (chapter_id) do update set translation_revision_id = excluded.translation_revision_id, context_json = excluded.context_json,
      prior_chapter_number = excluded.prior_chapter_number, generator = excluded.generator, created_at = excluded.created_at
  `);
  const saveMemory = database.prepare(`
    insert into novel_context_memory (novel_id, chapter_number, memory_json, updated_at) values (?, ?, ?, ?)
    on conflict (novel_id) do update set chapter_number = excluded.chapter_number, memory_json = excluded.memory_json, updated_at = excluded.updated_at
  `);
  const building = new Set();
  const started = new Set();
  const failures = new Map();
  const latest = new Map();
  let queue = Promise.resolve();
  let stopped = false;

  function state(chapter) {
    const row = stored.get(chapter.id);
    if (row && row.translation_revision_id === chapter.translationRevisionId) {
      return { status: 'ready', context: JSON.parse(row.context_json), priorChapterNumber: row.prior_chapter_number };
    }
    if (building.has(chapter.id)) return { status: started.has(chapter.id) ? 'building' : 'waiting' };
    if (failures.has(chapter.id)) return { status: 'failed', error: failures.get(chapter.id) };
    return { status: 'none' };
  }

  async function build(novelId, chapterNumber) {
    const chapter = repositories.chapters.getReaderChapter(novelId, chapterNumber);
    if (!chapter.translationRevisionId) throw new ConflictError('this chapter has no English yet');
    const served = repositories.served.serve({ novelId, chapterId: chapter.id, originalText: chapter.originalText, revisionId: chapter.translationRevisionId });
    const evidence = {
      title: served.translatedTitle ?? chapter.title,
      paragraphs: served.paragraphs.map((translation, index) => ({ source: served.sourceParagraphs[index] ?? '', translation }))
    };
    const prior = priorContext.get(novelId, chapterNumber);
    const priorFacts = prior ? JSON.parse(prior.context_json) : null;
    const memory = memoryRow.get(novelId);
    // The novel-wide memory runs ahead of a chapter rebuilt behind it, so such a chapter gets only the chapter before it.
    const known = memory && memory.chapter_number < chapterNumber ? JSON.parse(memory.memory_json) : priorFacts?.characters ?? [];
    const previous = priorFacts ? { characters: charactersInChapter(known, evidence), location: priorFacts.location } : null;

    const model = readTranslationProfile(database, novelId).model;
    let context = validateNovelContext(await provider.buildNovelContext(evidence, previous, { model }));
    const fields = contextCjkFields(context);
    if (fields.length > 0) context = applyContextTranslations(context, await provider.translateNovelContextFields(fields, { model }));

    const now = clock().toISOString();
    database.exec('begin immediate');
    try {
      saveContext.run(chapter.id, chapter.translationRevisionId, JSON.stringify(context), prior?.chapter_number ?? null, `${provider.provider}/${model ?? provider.model}`, now);
      if (!memory || memory.chapter_number < chapterNumber) {
        saveMemory.run(novelId, chapterNumber, JSON.stringify(mergeCharacterMemory(known, context.characters)), now);
      }
      database.exec('commit');
    } catch (error) {
      database.exec('rollback');
      throw error;
    }
  }

  return {
    inFlight: () => building.size,

    getContext({ novelId, chapterNumber }) {
      return state(repositories.chapters.getReaderChapter(novelId, Number(chapterNumber)));
    },

    close() {
      stopped = true;
    },

    // One build at a time: each holds the model for a minute or more, like a translation. Only the chapter last asked for
    // in a novel is built, so paging through ten chapters does not queue ten builds.
    startContext({ novelId, chapterNumber }) {
      const chapter = repositories.chapters.getReaderChapter(novelId, Number(chapterNumber));
      if (!chapter.translationRevisionId) throw new ConflictError('this chapter has no English yet');
      latest.set(novelId, chapter.id);
      const current = state(chapter);
      if (current.status !== 'none' && current.status !== 'failed') return current;
      failures.delete(chapter.id);
      building.add(chapter.id);
      const wanted = () => !stopped && latest.get(novelId) === chapter.id;
      queue = queue
        .then(async () => {
          while (wanted() && !isIdle()) await new Promise((resolve) => setTimeout(resolve, idlePollMs).unref());
          if (!wanted()) return;
          started.add(chapter.id);
          await build(novelId, chapter.chapterNumber);
        })
        .catch((error) => failures.set(chapter.id, error.message))
        .finally(() => {
          building.delete(chapter.id);
          started.delete(chapter.id);
        });
      return state(chapter);
    }
  };
}
