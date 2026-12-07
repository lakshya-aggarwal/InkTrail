import { ConflictError, ValidationError } from '../domain/errors.js';
import { memoryPresentIn } from '../translation/chunking.js';

const COOLDOWN_MS = 60_000;

export function createMetadataService({ repositories, adapterRegistry, provider, readProfile, clock }) {
  const metadata = repositories.metadata;
  const running = new Map();

  function metadataSource(novelId) {
    for (const source of metadata.listSources(novelId)) {
      const adapter = adapterRegistry.getMetadataAdapter(source.url);
      if (adapter) return { adapter, url: source.url };
    }
    return null;
  }

  const get = (novelId) => ({ ...metadata.get(novelId), canRefresh: metadataSource(novelId) !== null });

  async function fetchFromSource(novelId, { adapter, url }) {
    const last = metadata.lastFetchedAt(novelId, adapter.site);
    if (last && clock() - new Date(last) < COOLDOWN_MS) return [];
    const { coverUrl, ...found } = await adapter.fetchMetadata(url);
    metadata.saveFetched(novelId, adapter.site, found);
    if (!coverUrl || metadata.coverSourceUrl(novelId) === coverUrl) return [];
    try {
      metadata.saveCover(novelId, { ...await adapter.fetchCover(coverUrl), sourceUrl: coverUrl });
      return [];
    } catch {
      return ['The cover could not be downloaded.'];
    }
  }

  // Stored fetch results stay even when the model is busy or down; the next refresh retries the English summary.
  async function translateSummary(novelId) {
    const { fields } = metadata.get(novelId);
    const original = fields.summary_original?.value;
    if (!original || fields.summary_en) return [];
    try {
      const verifiedMemory = memoryPresentIn(repositories.memory.listVerifiedMemoryEntries(novelId), original);
      const { styleNotes } = readProfile(novelId);
      const { paragraphs } = await provider.translate({ originalChinese: original, verifiedMemory, ...(styleNotes ? { styleNotes } : {}) });
      const summary = paragraphs.filter(Boolean).join('\n\n');
      if (!summary) throw new Error('empty summary');
      metadata.saveMachineSummary(novelId, summary);
      return [];
    } catch {
      return ['The summary could not be translated. Refresh again to retry.'];
    }
  }

  async function refresh(novelId) {
    const source = metadataSource(novelId);
    if (!source) throw new ConflictError('this novel has no source that provides details; edit them by hand');
    const warnings = [...await fetchFromSource(novelId, source), ...await translateSummary(novelId)];
    return { ...get(novelId), warnings };
  }

  return {
    get,
    refresh(novelId) {
      if (!running.has(novelId)) running.set(novelId, refresh(novelId).finally(() => running.delete(novelId)));
      return running.get(novelId);
    },
    edit(novelId, input) {
      if (Object.keys(input).some((key) => key !== 'fields' && key !== 'tags')) throw new ValidationError('input may contain only fields and tags');
      metadata.edit(novelId, input);
      return get(novelId);
    },
    resolveTag(novelId, input) {
      metadata.resolveUnmapped(novelId, input);
      return get(novelId);
    },
    getCover: (novelId) => metadata.getCover(novelId)
  };
}
