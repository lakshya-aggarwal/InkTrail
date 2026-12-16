import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createChapterRepository } from './chapters/chapter-repository.js';
import { openDatabase } from './db/database.js';
import { migrate } from './db/migrate.js';
import { createNovelContextService } from './context/novel-context-service.js';
import { createTranslationSettings } from './translation/translation-settings.js';
import { createFeedbackVerificationService } from './feedback/feedback-verification-service.js';
import { createEpubBuilder, writeEpubArchive } from './epub/epub-builder.js';
import { createExportRepository } from './epub/export-repository.js';
import { createExportRoot } from './epub/export-root.js';
import { createRouter } from './http/router.js';
import { backupLocalData } from './storage/local-data-backup.js';
import { createJobRepository } from './jobs/job-repository.js';
import { createJobService } from './jobs/job-service.js';
import { createTranslationJobRunner } from './jobs/translation-job-runner.js';
import { createMemoryRepository } from './memory/memory-repository.js';
import { createLearnedNameRepository } from './memory/learned-name-repository.js';
import { createNameLearningService } from './memory/name-learning-service.js';
import { createNovelRepository } from './novels/novel-repository.js';
import { createProgressRepository } from './reading/progress-repository.js';
import { createServedTextService } from './corrections/served-text.js';
import { createLibraryRepository } from './library/library-repository.js';
import { createMetadataRepository } from './library/metadata-repository.js';
import { createMetadataService } from './library/metadata-service.js';
import { createEpubImportService } from './library/epub-import-service.js';
import { createLibraryService } from './services/library-service.js';
import { createAdapterRegistry } from './sources/adapter-registry.js';
import { createKujiangAdapter } from './sources/kujiang-adapter.js';
import { createIqiyiAdapter } from './sources/iqiyi-adapter.js';
import { createPiaotiaAdapter } from './sources/piaotia-adapter.js';
import { createLinkService } from './sources/link-service.js';
import { createReadingTranslator } from './translation/reading-translator.js';
import { createWebLinkRepository } from './sources/web-link-repository.js';
import { createChapterSearch } from './search/chapter-search.js';
import { createSourceImportService } from './sources/source-import-service.js';
import { createSourceIdentityRepository } from './sources/source-identity-repository.js';
import { createSourceCatalogRepository } from './sources/source-catalog-repository.js';
import { createSourceCatalogService } from './sources/source-catalog-service.js';
import { createSourceRepository } from './sources/source-repository.js';
import { createNovelPingExtractor } from './sources/novelping-extractor.js';
import { createSourceResolutionRepository } from './sources/source-resolution-repository.js';
import { createSourceResolutionService } from './sources/source-resolution-service.js';
import { createOllamaTranslationProvider } from './translation/ollama-translation-provider.js';
import { createQualityFindingRepository } from './translation/quality-finding-repository.js';
import { readTranslationProfile } from './translation/chunking.js';
import { createTranslationService } from './translation/translation-service.js';

const browserAssets = new Map([
  ['/', { path: new URL('../public/index.html', import.meta.url), type: 'text/html; charset=utf-8' }],
  ['/app.js', { path: new URL('../public/app.js', import.meta.url), type: 'text/javascript; charset=utf-8' }],
  ['/reading.js', { path: new URL('../public/reading.js', import.meta.url), type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { path: new URL('../public/styles.css', import.meta.url), type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { path: new URL('../desktop/assets/icon.svg', import.meta.url), type: 'image/svg+xml' }]
]);

async function serveBrowserAsset(request, response) {
  if (request.method !== 'GET') return false;
  const asset = browserAssets.get(new URL(request.url ?? '/', 'http://localhost').pathname);
  if (!asset) return false;
  response.writeHead(200, { 'content-type': asset.type });
  response.end(await readFile(asset.path));
  return true;
}

export async function createApp({ databasePath, exportRoot = join(dirname(databasePath), 'exports'), fetch = globalThis.fetch, translationProvider = createOllamaTranslationProvider({ fetch }), writeEpubArchive: archiveWriter = writeEpubArchive, runnerOptions = {}, piaotiaOptions = {}, readingOptions = {}, nameLearningOptions = {}, novelPingExtractor = createNovelPingExtractor({ fetch }) }) {
  const database = openDatabase({ databasePath });
  try {
    migrate(database);
  } catch (error) {
    database.close();
    throw error;
  }
  const clock = () => new Date();
  const repositories = {
    novels: createNovelRepository(database, clock),
    chapters: createChapterRepository(database, clock),
    progress: createProgressRepository(database, clock),
    library: createLibraryRepository(database, clock),
    metadata: createMetadataRepository(database, clock),
    sources: createSourceRepository(database, clock),
    findings: createQualityFindingRepository(database, clock),
    memory: createMemoryRepository(database, clock),
    learnedNames: createLearnedNameRepository(database, clock),
    jobs: createJobRepository(database, clock),
    served: createServedTextService(database),
    exports: createExportRepository(database, clock, { served: createServedTextService(database) }),
    catalogs: createSourceCatalogRepository(database, clock),
    resolutions: createSourceResolutionRepository(database, clock),
    sourceIdentities: createSourceIdentityRepository(database, clock),
    webLinks: createWebLinkRepository(database, clock)
  };
  const exports = createExportRoot({ exportRoot });
  try {
    await exports.recoverTemporaryFiles();
  } catch (error) {
    database.close();
    throw error;
  }
  const kujiangAdapter = createKujiangAdapter({ fetch });
  const iqiyiAdapter = createIqiyiAdapter({ fetch });
  const adapterRegistry = createAdapterRegistry([kujiangAdapter, iqiyiAdapter, createPiaotiaAdapter({ fetch, ...piaotiaOptions })]);
  const sourceImportService = createSourceImportService({
    database,
    repositories,
    adapterRegistry,
    clock
  });
  const sourceCatalogService = createSourceCatalogService({ database, repositories, adapterRegistry });
  const sourceResolutionService = createSourceResolutionService({
    database,
    repositories,
    novelPingExtractor,
    catalogAdapterFactory: (candidateIdentities) => [
      createKujiangAdapter({ fetch, candidateIdentities: candidateIdentities.filter((identity) => identity.site === 'kujiang') }),
      createIqiyiAdapter({ fetch, candidateIdentities: candidateIdentities.filter((identity) => identity.site === 'iqiyi') })
    ]
  });
  const translationService = createTranslationService({ database, repositories, provider: translationProvider });
  const epubBuilder = createEpubBuilder({ exports: repositories.exports, exportRoot: exports, writeArchive: archiveWriter });
  const runner = createTranslationJobRunner({
    jobs: repositories.jobs,
    translationService,
    sourceImportService,
    epubBuilder,
    clock,
    ...runnerOptions
  });
  await runner.start();
  const jobService = createJobService({ database, library: repositories.library, jobs: repositories.jobs, exports: repositories.exports, runner });
  const chapterSearch = createChapterSearch({ database, served: repositories.served });
  // Works through the index queue in slices small enough to keep requests responsive.
  let indexTimer;
  const indexSlice = () => {
    let handled = 0;
    try {
      handled = chapterSearch.indexPending(25);
    } catch (error) {
      console.error(`chapter indexing paused: ${error.message}`);
    }
    indexTimer = setTimeout(indexSlice, handled > 0 ? 10 : 2_000).unref();
  };
  indexTimer = setTimeout(indexSlice, 0).unref();
  const linkService = createLinkService({ repositories, adapterRegistry, sourceCatalogService, sourceImportService, jobService });
  const readingTranslator = createReadingTranslator({ repositories, translationService, linkService, ...readingOptions });
  const nameLearningService = createNameLearningService({ database, repositories, provider: translationProvider, clock });
  // Learns names from new translations one chapter at a time, only while nothing is being translated: there is one model.
  const { idleMs = 15_000, busyMs = 1_000 } = nameLearningOptions;
  let closing = false;
  let learnTimer;
  const feedbackVerificationService = createFeedbackVerificationService({ database, repositories, provider: translationProvider, clock });
  // A feedback check or a novel context build holds the model for minutes, like a translation. Context waits for the
  // translations a reader is waiting on; name learning waits for everything.
  const translationsIdle = () => !closing && translationService.inFlight() === 0 && feedbackVerificationService.inFlight() === 0 && readingTranslator.isIdle() && !repositories.jobs.hasActiveTranslationJob();
  const novelContextService = createNovelContextService({ database, repositories, provider: translationProvider, clock, isIdle: translationsIdle });
  const translationIdle = () => translationsIdle() && novelContextService.inFlight() === 0;
  const learnSlice = async () => {
    let learned = false;
    try {
      learned = translationIdle() && await nameLearningService.learnNext({ shouldContinue: translationIdle });
    } catch (error) {
      if (!closing) console.error(`name learning paused: ${error.message}`);
    }
    if (!closing) learnTimer = setTimeout(learnSlice, learned ? busyMs : idleMs).unref();
  };
  learnTimer = setTimeout(learnSlice, idleMs).unref();
  let runningBackup = null;
  const router = createRouter({
    libraryService: createLibraryService(repositories, sourceImportService),
    translationService,
    feedbackVerificationService,
    novelContextService,
    translationSettings: createTranslationSettings(database, clock),
    jobService,
    linkService,
    readingTranslator,
    nameLearningService,
    sourceCatalogService,
    sourceResolutionService,
    chapterSearch,
    // Backups sit beside the data folder, never inside it, so a backup cannot contain earlier backups.
    // A second request while one runs (two tabs, a double click) shares it; the backup lock would otherwise refuse it.
    createBackup: () => runningBackup ??= backupLocalData({
      dataDirectory: dirname(databasePath),
      databaseFile: basename(databasePath),
      database,
      backupDirectory: join(`${dirname(databasePath)}-backups`, clock().toISOString().replaceAll(':', '-'))
    }).finally(() => { runningBackup = null; }),
    metadataService: createMetadataService({ repositories, adapterRegistry, provider: translationProvider, readProfile: (novelId) => readTranslationProfile(database, novelId), clock }),
    epubBuilder,
    epubImportService: createEpubImportService({ database, repositories, clock }),
    repositories
  });
  const server = createServer(async (request, response) => {
    if (await serveBrowserAsset(request, response)) return;
    await router(request, response);
  });
  let closePromise = null;

  return {
    server,
    sourceImportService,
    runner,
    close: () => {
      if (closePromise !== null) return closePromise;
      closePromise = (async () => {
        closing = true;
        let serverError = null;
        try {
          await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        } catch (error) {
          serverError = error;
        }
        await runner.stop();
        clearTimeout(indexTimer);
        clearTimeout(learnTimer);
        novelContextService.close();
        database.close();
        if (serverError) throw serverError;
      })();
      return closePromise;
    }
  };
}
