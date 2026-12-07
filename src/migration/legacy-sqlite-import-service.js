import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Imports the live legacy WebNovels store (webnovels.sqlite plus its JSON state) into one InkTrail novel.
// It opens the legacy files read-only, matches chapters by exact source URL, keeps every stored translation version
// as an append-only revision, and is safe to run again while the legacy side keeps translating.

const SITE = 'kujiang';
const PROVIDER = 'legacy-sqlite';

export class LegacySqliteImportError extends Error {}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function withinTransaction(database, action) {
  database.exec('begin immediate');
  try {
    const result = action();
    database.exec('commit');
    return result;
  } catch (error) {
    database.exec('rollback');
    throw error;
  }
}

function parseEntry(row) {
  const entry = JSON.parse(row.entry);
  if (!Array.isArray(entry.paragraphs) || entry.paragraphs.length === 0) {
    throw new LegacySqliteImportError(`legacy translation ${row.cache_key} has no paragraphs`);
  }
  return entry;
}

// The legacy store keeps several versions per chapter. The version it SERVES is the one chapters.cache_key names, so it
// must become the newest revision, whatever its timestamp says.
function orderVersions(versions, servedKey) {
  const stamp = (version) => version.translated_at || version.updated_at || '';
  const others = versions.filter((version) => version.cache_key !== servedKey)
    .sort((left, right) => stamp(left).localeCompare(stamp(right)));
  return [...others, versions.find((version) => version.cache_key === servedKey)];
}

function sourceTextOf(entry) {
  return entry.paragraphs.map(({ source }) => source).join('\n\n');
}

function translationTextOf(entry) {
  return entry.paragraphs.map(({ translation }) => translation).join('\n\n');
}

// True when joining with a blank line and splitting again gives back exactly these paragraphs.
function splitsExactly(paragraphs) {
  const parts = paragraphs.join('\n\n').split('\n\n');
  return parts.length === paragraphs.length && parts.every((part, index) => part === paragraphs[index]);
}

function versionMeta(version, entry, served, sourceParagraphs) {
  const meta = {
    legacy: true,
    cacheKey: version.cache_key,
    promptVersion: version.prompt_version,
    translatedAt: version.translated_at || null,
    served,
    paragraphCount: entry.paragraphs.length
  };
  if (entry.numbersChecked) meta.numbersChecked = entry.numbersChecked;
  if (entry.pronounsChecked) meta.pronounsChecked = entry.pronounsChecked;
  // A paragraph that itself contains a blank line cannot be recovered by splitting the joined text, so keep the exact array.
  if (!splitsExactly(entry.paragraphs.map(({ translation }) => translation))) {
    meta.translationParagraphs = entry.paragraphs.map(({ translation }) => translation);
  }
  // When InkTrail's stored Chinese text is split differently, per-paragraph corrections need the legacy split.
  if (sourceParagraphs) meta.sourceParagraphs = sourceParagraphs;
  return meta;
}

function plan({ database, legacy, catalog, novelId }) {
  const catalogByUrl = new Map(catalog.entries.map((entry) => [entry.sourceUrl, entry]));
  const served = legacy.prepare('select source_url, cache_key from chapters order by source_url').all();
  const versionsByUrl = new Map();
  for (const row of legacy.prepare('select cache_key, source_url, model, prompt_version, translated_at, updated_at, entry from translations').all()) {
    if (!versionsByUrl.has(row.source_url)) versionsByUrl.set(row.source_url, []);
    versionsByUrl.get(row.source_url).push(row);
  }

  const chapterSource = novelId
    ? database.prepare('select chapter_id from chapter_sources where novel_id = ? and site = ? and normalized_url = ?')
    : null;
  const chapterById = database.prepare('select id, chapter_number, original_text from chapters where id = ?');
  const numberTaken = novelId ? database.prepare('select id from chapters where novel_id = ? and chapter_number = ?') : null;

  const issues = new Map();
  const note = (code, url) => {
    if (!issues.has(code)) issues.set(code, []);
    issues.get(code).push(url);
  };
  const items = [];
  const claimedOrdinals = new Set();

  for (const { source_url: url, cache_key: servedKey } of served) {
    const catalogEntry = catalogByUrl.get(url);
    const versions = versionsByUrl.get(url) ?? [];
    if (!catalogEntry) { note('not_in_catalog', url); continue; }
    if (!versions.some((version) => version.cache_key === servedKey)) { note('served_translation_missing', url); continue; }
    if (claimedOrdinals.has(catalogEntry.ordinal)) { note('duplicate_ordinal', url); continue; }
    claimedOrdinals.add(catalogEntry.ordinal);

    const servedVersion = versions.find((version) => version.cache_key === servedKey);
    const servedEntry = parseEntry(servedVersion);
    const legacySource = sourceTextOf(servedEntry);
    const existing = chapterSource?.get(novelId, SITE, url);
    let status = 'new';
    let chapterId = null;
    if (existing) {
      const chapter = chapterById.get(existing.chapter_id);
      chapterId = chapter.id;
      if (chapter.chapter_number !== catalogEntry.ordinal) { note('ordinal_conflict', url); continue; }
      status = chapter.original_text === legacySource ? 'aligned' : 'source_differs';
    } else if (novelId && numberTaken.get(novelId, catalogEntry.ordinal)) {
      note('ordinal_taken', url);
      continue;
    }
    if (status === 'new' && !splitsExactly(servedEntry.paragraphs.map(({ source }) => source))) status = 'new_source_split_kept';
    if ((status === 'new' || status === 'new_source_split_kept') && /^第.{1,12}章/.test(servedEntry.paragraphs[0].source)) note('title_line_in_legacy_source', url);
    if (status === 'source_differs') note('source_text_differs', url);

    const roundTrips = versions.every((version) => {
      const entry = version.cache_key === servedKey ? servedEntry : parseEntry(version);
      return splitsExactly(entry.paragraphs.map(({ translation }) => translation));
    });
    if (!roundTrips) note('translation_paragraphs_kept_exact', url);

    items.push({ url, ordinal: catalogEntry.ordinal, sourceTitle: catalogEntry.sourceTitle, chapterId, status, servedKey, versions, servedEntry, legacySource });
  }
  return { items, issues };
}

const BLOCKING = new Set(['not_in_catalog', 'served_translation_missing', 'duplicate_ordinal', 'ordinal_conflict', 'ordinal_taken']);

function readMemory(memory) {
  const terms = Array.isArray(memory?.terms) ? memory.terms : [];
  const corrections = Array.isArray(memory?.corrections) ? memory.corrections : [];
  return { terms: terms.filter((term) => text(term.source) && text(term.translation)), corrections: corrections.filter((rule) => rule.from) };
}

export function importLegacyLibrary({ database, repositories, clock, legacyDatabasePath, memory, readingProgress, catalog, bookUrl, novelTitle, dryRun = false }) {
  const legacy = new DatabaseSync(legacyDatabasePath, { readOnly: true });
  try {
    const novelSource = repositories.sources.findNovelSourceByCanonicalUrl({ site: SITE, normalizedUrl: bookUrl });
    if (!novelSource && !text(novelTitle)) throw new LegacySqliteImportError('novel title is required to create a new novel');
    const novelId = novelSource?.novelId ?? null;
    const { items, issues } = plan({ database, legacy, catalog, novelId });
    const { terms, corrections } = readMemory(memory);

    const blocked = [...issues.keys()].filter((code) => BLOCKING.has(code));
    const report = {
      dryRun,
      bookUrl,
      novelId,
      createsNovel: !novelSource,
      legacyChapters: legacy.prepare('select count(*) as count from chapters').get().count,
      importable: items.length,
      chapters: {
        new: items.filter((item) => item.status === 'new' || item.status === 'new_source_split_kept').length,
        newWithExactSourceSplitKept: items.filter((item) => item.status === 'new_source_split_kept').length,
        aligned: items.filter((item) => item.status === 'aligned').length,
        sourceDiffers: items.filter((item) => item.status === 'source_differs').length
      },
      revisionsToConsider: items.reduce((sum, item) => sum + item.versions.length, 0),
      glossaryTerms: terms.length,
      corrections: corrections.length,
      issues: [...issues].map(([code, urls]) => ({ code, blocking: BLOCKING.has(code), count: urls.length, examples: urls.slice(0, 3) }))
    };
    if (blocked.length > 0) {
      report.aborted = `blocking issues: ${blocked.join(', ')}`;
      return report;
    }
    if (dryRun) return report;

    const learned = legacy.prepare('select source, translation, type, gender, chapters, status, first_seen, last_seen, suggested from learned_names').all();
    report.learnedNames = learned.length;

    withinTransaction(database, () => {
      let activeNovelId = novelId;
      let activeNovelSource = novelSource;
      if (!activeNovelId) {
        const novel = repositories.novels.createNovel({ title: novelTitle, sourceUrl: bookUrl });
        activeNovelId = novel.id;
        activeNovelSource = repositories.sources.createOrGetNovelSource({
          novelId: novel.id, site: SITE, externalNovelId: bookUrl.split('/').at(-1), sourceUrl: bookUrl, normalizedUrl: bookUrl, title: novelTitle
        });
      }
      report.novelId = activeNovelId;

      const knownCacheKeys = database.prepare("select json_extract(meta_json, '$.cacheKey') as cache_key from translation_revisions where chapter_id = ? and provider = 'legacy-sqlite'");
      let revisionsAdded = 0;
      let reasserted = 0;
      for (const item of items) {
        let chapterId = item.chapterId;
        if (!chapterId) {
          const chapter = repositories.chapters.recordChapter({
            novelId: activeNovelId, chapterNumber: item.ordinal, title: item.sourceTitle, originalText: item.legacySource, sourceUrl: item.url
          });
          chapterId = chapter.id;
          repositories.sources.createChapterSource({
            novelId: activeNovelId,
            chapterId,
            novelSourceId: activeNovelSource.id,
            site: SITE,
            externalChapterId: item.url.split('/').at(-1),
            sourceUrl: item.url,
            normalizedUrl: item.url,
            sourceTitle: item.sourceTitle,
            previousSourceUrl: null,
            nextSourceUrl: null,
            fetchedAt: clock().toISOString(),
            contentSha256: sha256(item.legacySource)
          });
        }
        const sourceParagraphs = item.status === 'source_differs' || item.status === 'new_source_split_kept' ? item.servedEntry.paragraphs.map(({ source }) => source) : null;
        const known = new Set(knownCacheKeys.all(chapterId).map((row) => row.cache_key));

        for (const version of orderVersions(item.versions, item.servedKey)) {
          if (known.has(version.cache_key)) continue;
          const entry = version.cache_key === item.servedKey ? item.servedEntry : parseEntry(version);
          repositories.chapters.addTranslationRevision({
            chapterId,
            translatedText: translationTextOf(entry),
            translatedTitle: entry.title ?? null,
            provider: PROVIDER,
            model: version.model,
            meta: versionMeta(version, entry, version.cache_key === item.servedKey, sourceParagraphs)
          });
          revisionsAdded += 1;
        }

        // If the legacy side now serves a different version, make it the newest again, unless InkTrail translated since.
        const latest = repositories.chapters.getLatestRevisionDetail(chapterId);
        if (latest.provider === PROVIDER && latest.meta.cacheKey !== item.servedKey) {
          const servedVersion = item.versions.find((version) => version.cache_key === item.servedKey);
          repositories.chapters.addTranslationRevision({
            chapterId,
            translatedText: translationTextOf(item.servedEntry),
            translatedTitle: item.servedEntry.title ?? null,
            provider: PROVIDER,
            model: servedVersion.model,
            meta: { ...versionMeta(servedVersion, item.servedEntry, true, sourceParagraphs), reasserted: true }
          });
          reasserted += 1;
        }
      }
      report.revisionsAdded = revisionsAdded;
      report.reasserted = reasserted;

      terms.forEach((term, position) => {
        repositories.memory.saveVerifiedMemoryEntry({
          novelId: activeNovelId,
          sourceTerm: term.source,
          preferredRendering: term.translation,
          semanticScope: text(term.type) ?? 'term',
          evidence: JSON.stringify({ origin: 'legacy-glossary', position, type: term.type ?? null, gender: term.gender ?? null, note: term.note ?? null }),
          confidence: 1
        });
      });

      database.prepare("delete from corrections where novel_id = ? and origin = 'legacy'").run(activeNovelId);
      const insertCorrection = database.prepare(`
        insert into corrections (id, novel_id, source_term, from_text, to_text, unless_text, origin, created_at)
        values (?, ?, ?, ?, ?, ?, 'legacy', ?)
      `);
      corrections.forEach((rule, index) => {
        insertCorrection.run(`legacy-${activeNovelId}-${String(index).padStart(5, '0')}`, activeNovelId, rule.source ?? null, rule.from, rule.to ?? '', rule.unless ?? null, clock().toISOString());
      });

      const upsertName = database.prepare(`
        insert into learned_names (novel_id, source, translation, type, gender, suggested, chapters_json, status, first_seen, last_seen)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(novel_id, source, translation) do update set
          type = excluded.type, gender = excluded.gender, suggested = excluded.suggested,
          chapters_json = excluded.chapters_json, status = excluded.status, last_seen = excluded.last_seen
      `);
      for (const name of learned) {
        let chaptersJson = '[]';
        try { chaptersJson = JSON.stringify(JSON.parse(name.chapters)); } catch { /* keep the empty list */ }
        upsertName.run(activeNovelId, name.source, name.translation, name.type, name.gender, name.suggested, chaptersJson, name.status, name.first_seen, name.last_seen);
      }

      const progressUrl = text(readingProgress?.sourceUrl) ?? text(readingProgress?.url);
      if (progressUrl) {
        const target = database.prepare(`
          select chapters.id, chapters.chapter_number from chapter_sources
          join chapters on chapters.id = chapter_sources.chapter_id
          where chapter_sources.novel_id = ? and chapter_sources.normalized_url = ?
        `).get(activeNovelId, progressUrl);
        const readAt = text(readingProgress.readAt) ?? clock().toISOString();
        const current = database.prepare('select updated_at from reading_progress where novel_id = ?').get(activeNovelId);
        if (target && (!current || current.updated_at < readAt)) {
          database.prepare(`
            insert into reading_progress (novel_id, chapter_number, updated_at, chapter_id) values (?, ?, ?, ?)
            on conflict(novel_id) do update set chapter_number = excluded.chapter_number, updated_at = excluded.updated_at, chapter_id = excluded.chapter_id
          `).run(activeNovelId, target.chapter_number, readAt, target.id);
          // The legacy reader keeps only a position: everything before it counts as read, as migration 023 assumed.
          database.prepare('insert or ignore into chapter_read_state (novel_id, chapter_id, read_at) select novel_id, id, ? from chapters where novel_id = ? and chapter_number < ?')
            .run(readAt, activeNovelId, target.chapter_number);
          report.progress = { chapterNumber: target.chapter_number };
        }
      }
    });
    return report;
  } finally {
    legacy.close();
  }
}
