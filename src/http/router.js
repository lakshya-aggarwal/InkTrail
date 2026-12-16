import { ConflictError, NotFoundError, SourceFetchError, TranslationProviderError, ValidationError } from '../domain/errors.js';
import { InvalidJsonError, readEpubBody, readJson, UnsupportedMediaTypeError, writeJson } from './json.js';

function errorBody(code, message, retryable, resourceId) {
  return {
    error: {
      code,
      message,
      retryable,
      ...(resourceId === undefined ? {} : { resourceId })
    }
  };
}

function routeError(response, error, resourceId) {
  if (error instanceof UnsupportedMediaTypeError) {
    writeJson(response, 415, errorBody('unsupported_media_type', error.message, false));
    return;
  }
  if (error instanceof InvalidJsonError) {
    writeJson(response, 400, errorBody('invalid_json', error.message, false));
    return;
  }
  if (error instanceof SourceFetchError) {
    const previewOnly = !error.retryable;
    writeJson(response, previewOnly ? 422 : 502, errorBody(previewOnly ? 'source_preview_only' : 'source_fetch_failed', previewOnly ? 'Source chapter only provides a preview' : 'Source chapter could not be fetched', !previewOnly));
    return;
  }
  if (error instanceof TranslationProviderError) {
    writeJson(response, 502, errorBody('translation_provider_failed', 'Translation provider could not complete the request', true));
    return;
  }
  if (error instanceof ValidationError) {
    writeJson(response, 400, errorBody('validation_error', error.message, false));
    return;
  }
  if (error instanceof NotFoundError) {
    writeJson(response, 404, errorBody('not_found', error.message, false, resourceId));
    return;
  }
  if (error instanceof ConflictError) {
    writeJson(response, 409, errorBody('conflict', error.message, false));
    return;
  }
  writeJson(response, 500, errorBody('internal_error', 'Internal server error', true));
}

function decodePathParameter(response, value) {
  try {
    return decodeURIComponent(value);
  } catch {
    writeJson(response, 400, errorBody('validation_error', 'Malformed URL path parameter', false));
    return undefined;
  }
}

async function handle(response, resourceId, action) {
  try {
    await action();
  } catch (error) {
    routeError(response, error, typeof resourceId === 'function' ? resourceId(error) : resourceId);
  }
}

async function readObject(request) {
  const input = await readJson(request);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('input must be an object');
  }
  return input;
}

function chapterResourceId(error, novelId, chapterNumber) {
  return error instanceof NotFoundError && error.message === 'novel not found' ? novelId : chapterNumber;
}

function queryValue(searchParams, name) {
  const value = searchParams.get(name);
  if (value === null || value.trim().length === 0) throw new ValidationError(`${name} is required`);
  return value.trim();
}

function idempotencyKey(request) {
  const value = request.headers['idempotency-key'];
  if (value === undefined) return null;
  if (Array.isArray(value) || typeof value !== 'string' || value.trim().length === 0 || value.length > 500) {
    throw new ValidationError('Idempotency-Key is invalid');
  }
  return value.trim();
}

function sourceCatalogInput(input) {
  if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'bookUrl')) {
    throw new ValidationError('input must contain only bookUrl');
  }
  return input;
}

function sourceResolutionInput(input) {
  if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'novelPingUrl')) {
    throw new ValidationError('input must contain only novelPingUrl');
  }
  return input;
}

function sourceIdentityInput(input) {
  const allowed = new Set(['bookUrl', 'novelTitle', 'novelTitleAliases', 'author', 'authorAliases', 'chapterTitleAliases']);
  if (!Object.hasOwn(input, 'bookUrl') || !Object.hasOwn(input, 'novelTitle') || Object.keys(input).some((key) => !allowed.has(key))) {
    throw new ValidationError('input must contain bookUrl and novelTitle with no unsupported fields');
  }
  return input;
}

function sourceIdentityResource(identity) {
  return {
    id: identity.id,
    site: identity.site,
    canonicalBookUrl: identity.canonicalBookUrl,
    novelTitle: identity.novelTitle,
    novelTitleAliases: identity.novelTitleAliases,
    author: identity.author,
    authorAliases: identity.authorAliases,
    chapterTitleAliases: identity.chapterTitleAliases,
    createdAt: identity.createdAt
  };
}

function sourceImportCatalogJobInput(input) {
  if (Object.keys(input).length !== 3 || !['novelId', 'type', 'target'].every((key) => Object.hasOwn(input, key))) {
    throw new ValidationError('input must contain only novelId, type, and target');
  }
  return input;
}

function sourceCatalogSummary(catalog) {
  return {
    id: catalog.id,
    site: catalog.site,
    canonicalBookUrl: catalog.canonicalBookUrl,
    entryCount: catalog.entryCount,
    importedEntryCount: catalog.importedEntryCount ?? 0,
    createdAt: catalog.createdAt
  };
}

function sourceCatalogDetail(snapshot, summary) {
  return {
    catalog: sourceCatalogSummary(summary),
    entries: snapshot.entries.map(({ id, ordinal, externalChapterId, sourceUrl, sourceTitle, createdAt }) => ({
      id,
      ordinal,
      externalChapterId,
      sourceUrl,
      sourceTitle,
      createdAt
    }))
  };
}

function parsedJson(value) {
  return JSON.parse(value);
}

function sourceResolutionSummary({ attempt, resolution }) {
  return {
    id: attempt.id,
    canonicalNovelPingUrl: attempt.canonicalNovelPingUrl,
    state: attempt.state,
    errorCode: attempt.errorCode,
    selectedCandidateId: attempt.selectedCandidateId,
    createdAt: attempt.createdAt,
    acceptedSource: resolution ? {
      resolutionId: resolution.id,
      novelSourceId: resolution.novelSourceId,
      catalogId: resolution.catalogId
    } : null
  };
}

function sourceResolutionDetail(detail, importEligible) {
  return {
    ...sourceResolutionSummary(detail),
    evidence: parsedJson(detail.attempt.evidenceJson),
    candidates: detail.candidates.map((candidate) => ({
      id: candidate.id,
      adapter: candidate.adapter,
      site: candidate.site,
      canonicalSourceIdentity: candidate.canonicalSourceIdentity,
      metadata: parsedJson(candidate.normalizedMetadataJson),
      aliases: parsedJson(candidate.declaredAliasesJson),
      catalogEntryOrdinal: candidate.catalogEntryOrdinal,
      catalogEntryExternalId: candidate.catalogEntryExternalId,
      componentScores: parsedJson(candidate.componentScoresJson),
      totalScore: candidate.totalScore,
      rank: candidate.rank,
      decisionReason: candidate.decisionReason
    })),
    decision: {
      state: detail.attempt.state,
      errorCode: detail.attempt.errorCode,
      selectedCandidateId: detail.attempt.selectedCandidateId
    },
    importEligible
  };
}

function sourceResolutionImportTarget(repositories, novelId, attemptId) {
  const detail = repositories.resolutions.getAttempt(novelId, attemptId);
  const { attempt, resolution } = detail;
  if (attempt.state !== 'resolved' || !resolution || resolution.candidateId !== attempt.selectedCandidateId) {
    throw new ConflictError('source resolution is not accepted for import');
  }
  const candidate = detail.candidates.find((item) => item.id === resolution.candidateId);
  if (!candidate || candidate.catalogId !== resolution.catalogId) {
    throw new ConflictError('accepted source resolution is stale');
  }
  const source = repositories.sources.findNovelSourceByCanonicalUrl({
    site: candidate.site,
    normalizedUrl: candidate.canonicalSourceIdentity
  });
  if (!source || source.id !== resolution.novelSourceId || source.novelId !== novelId) {
    throw new ConflictError('accepted source resolution is stale');
  }
  let snapshot;
  try {
    snapshot = repositories.catalogs.getSnapshot(novelId, resolution.catalogId);
  } catch {
    throw new ConflictError('accepted source resolution is stale');
  }
  if (snapshot.catalog.novelSourceId !== source.id
    || snapshot.catalog.site !== candidate.site
    || snapshot.catalog.canonicalBookUrl !== candidate.canonicalSourceIdentity
    || snapshot.catalog.contentSha256 !== candidate.contentSha256
    || !snapshot.entries.some((entry) => entry.id === resolution.catalogEntryId)) {
    throw new ConflictError('accepted source resolution is stale');
  }
  return { catalogId: snapshot.catalog.id };
}

function sourceResolutionIsImportEligible(repositories, novelId, attemptId) {
  try {
    sourceResolutionImportTarget(repositories, novelId, attemptId);
    return true;
  } catch {
    return false;
  }
}

async function writeDownload(response, download, exportId) {
  await new Promise((resolve, reject) => {
    download.stream.once('error', reject);
    response.once('error', reject);
    response.once('finish', resolve);
    response.writeHead(200, {
      'content-type': 'application/epub+zip',
      'content-length': download.byteSize,
      'content-disposition': `attachment; filename="${exportId}.epub"`
    });
    download.stream.pipe(response);
  });
}

export function createRouter({ libraryService, translationService, feedbackVerificationService, novelContextService, translationSettings, jobService, linkService, readingTranslator, nameLearningService, sourceCatalogService, sourceResolutionService, metadataService, epubBuilder, epubImportService, chapterSearch, repositories, createBackup }) {
  return async function router(request, response) {
    const { method } = request;
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');

    if (method === 'GET' && pathname === '/api/v1/health') {
      writeJson(response, 200, { status: 'ok' });
      return;
    }
    if (method === 'GET' && pathname === '/api/v1/translation-models') {
      await handle(response, undefined, async () => writeJson(response, 200, await translationService.listModels()));
      return;
    }
    if (method === 'GET' && pathname === '/api/v1/novels') {
      await handle(response, undefined, async () => writeJson(response, 200, { items: libraryService.listNovels() }));
      return;
    }
    if (method === 'POST' && pathname === '/api/v1/links') {
      await handle(response, undefined, async () => {
        const opened = await linkService.openLink(await readObject(request));
        writeJson(response, opened.created ? 201 : 200, opened);
      });
      return;
    }

    const readingStatusMatch = /^\/api\/v1\/novels\/([^/]+)\/reading$/.exec(pathname);
    if (method === 'GET' && readingStatusMatch) {
      const novelId = decodePathParameter(response, readingStatusMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => {
        libraryService.getNovel(novelId);
        writeJson(response, 200, readingTranslator.status(novelId));
      });
      return;
    }
    const readingMatch = /^\/api\/v1\/novels\/([^/]+)\/chapters\/([^/]+)\/reading$/.exec(pathname);
    if (method === 'POST' && readingMatch) {
      const novelId = decodePathParameter(response, readingMatch[1]);
      if (novelId === undefined) return;
      const chapterNumber = decodePathParameter(response, readingMatch[2]);
      if (chapterNumber === undefined) return;
      await handle(response, (error) => chapterResourceId(error, novelId, chapterNumber), async () => {
        libraryService.getReaderChapter(novelId, chapterNumber);
        writeJson(response, 202, readingTranslator.read(novelId, Number(chapterNumber)));
      });
      return;
    }

    const sourceUpdatesMatch = /^\/api\/v1\/novels\/([^/]+)\/source-updates$/.exec(pathname);
    if (method === 'POST' && sourceUpdatesMatch) {
      const novelId = decodePathParameter(response, sourceUpdatesMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, await linkService.checkForNewChapters(novelId)));
      return;
    }

    if (method === 'POST' && pathname === '/api/v1/novels') {
      await handle(response, undefined, async () => writeJson(response, 201, libraryService.createNovel(await readJson(request))));
      return;
    }

    if (method === 'POST' && (pathname === '/api/v1/epub-imports' || pathname === '/api/v1/epub-imports/preview')) {
      await handle(response, undefined, async () => {
        const buffer = await readEpubBody(request);
        const novelId = searchParams.get('novelId');
        if (pathname.endsWith('/preview')) {
          writeJson(response, 200, epubImportService.preview(buffer, novelId));
          return;
        }
        const result = epubImportService.import(buffer, { novelId, title: searchParams.get('title'), fileName: searchParams.get('fileName') ?? undefined });
        writeJson(response, result.alreadyImported ? 200 : 201, result);
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/v1/backups') {
      // The JSON body is required so that another website cannot trigger this with a plain form post.
      await handle(response, undefined, async () => {
        await readObject(request);
        writeJson(response, 201, await createBackup());
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/search') {
      await handle(response, undefined, async () => writeJson(response, 200, chapterSearch.search({
        query: searchParams.get('q') ?? '',
        novelId: searchParams.get('novelId'),
        offset: Number(searchParams.get('offset') ?? 0)
      })));
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/library') {
      await handle(response, undefined, async () => writeJson(response, 200, { items: libraryService.listShelf(searchParams.get('q') ?? '') }));
      return;
    }
    if (method === 'GET' && pathname === '/api/v1/bookmarks') {
      await handle(response, undefined, async () => writeJson(response, 200, { items: libraryService.listBookmarks() }));
      return;
    }

    const shelfEntryMatch = /^\/api\/v1\/novels\/([^/]+)\/library-entry$/.exec(pathname);
    if (method === 'PATCH' && shelfEntryMatch) {
      const novelId = decodePathParameter(response, shelfEntryMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, libraryService.setShelfStatus(novelId, await readObject(request))));
      return;
    }

    const bookmarkCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/bookmarks$/.exec(pathname);
    if (bookmarkCollectionMatch && (method === 'GET' || method === 'POST')) {
      const novelId = decodePathParameter(response, bookmarkCollectionMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => {
        if (method === 'GET') writeJson(response, 200, { items: libraryService.listBookmarks(novelId) });
        else writeJson(response, 201, libraryService.addBookmark(novelId, await readObject(request)));
      });
      return;
    }

    const bookmarkMatch = /^\/api\/v1\/novels\/([^/]+)\/bookmarks\/([^/]+)$/.exec(pathname);
    if (bookmarkMatch && (method === 'PATCH' || method === 'DELETE')) {
      const novelId = decodePathParameter(response, bookmarkMatch[1]);
      if (novelId === undefined) return;
      const bookmarkId = decodePathParameter(response, bookmarkMatch[2]);
      if (bookmarkId === undefined) return;
      await handle(response, bookmarkId, async () => {
        if (method === 'PATCH') {
          writeJson(response, 200, libraryService.setBookmarkNote(novelId, bookmarkId, await readObject(request)));
          return;
        }
        libraryService.removeBookmark(novelId, bookmarkId);
        response.writeHead(204);
        response.end();
      });
      return;
    }

    const learnedNamesMatch = /^\/api\/v1\/novels\/([^/]+)\/learned-names(|\/approve|\/reject|\/approve-consistent)$/.exec(pathname);
    if (learnedNamesMatch) {
      const [, encodedNovelId, resource] = learnedNamesMatch;
      const action = {
        'GET ': async (novelId) => writeJson(response, 200, nameLearningService.list(novelId)),
        'POST /approve': async (novelId) => writeJson(response, 200, nameLearningService.approve(novelId, await readObject(request))),
        'POST /reject': async (novelId) => writeJson(response, 200, nameLearningService.reject(novelId, await readObject(request))),
        'POST /approve-consistent': async (novelId) => writeJson(response, 200, nameLearningService.approveConsistent(novelId))
      }[`${method} ${resource}`];
      if (action) {
        const novelId = decodePathParameter(response, encodedNovelId);
        if (novelId === undefined) return;
        await handle(response, novelId, () => action(novelId));
        return;
      }
    }

    const metadataMatch = /^\/api\/v1\/novels\/([^/]+)\/(metadata|metadata\/refresh|metadata\/unmapped-tags|cover)$/.exec(pathname);
    if (metadataMatch) {
      const [, encodedNovelId, resource] = metadataMatch;
      const action = {
        'GET metadata': async (novelId) => writeJson(response, 200, metadataService.get(novelId)),
        'PATCH metadata': async (novelId) => writeJson(response, 200, metadataService.edit(novelId, await readObject(request))),
        'POST metadata/refresh': async (novelId) => writeJson(response, 200, await metadataService.refresh(novelId)),
        'POST metadata/unmapped-tags': async (novelId) => writeJson(response, 200, metadataService.resolveTag(novelId, await readObject(request))),
        'GET cover': async (novelId) => {
          const { contentType, image } = metadataService.getCover(novelId);
          response.writeHead(200, { 'content-type': contentType, 'content-length': image.byteLength, 'x-content-type-options': 'nosniff' });
          response.end(image);
        }
      }[`${method} ${resource}`];
      if (action) {
        const novelId = decodePathParameter(response, encodedNovelId);
        if (novelId === undefined) return;
        await handle(response, novelId, () => action(novelId));
        return;
      }
    }

    if (pathname === '/api/v1/jobs') {
      if (method === 'GET') {
        await handle(response, undefined, async () => writeJson(response, 200, { items: jobService.listJobs(queryValue(searchParams, 'novelId')) }));
        return;
      }
      if (method === 'POST') {
        await handle(response, undefined, async () => {
          const input = await readObject(request);
          const result = input.type === 'source_import_catalog'
            ? await jobService.createSourceImportCatalogJob(sourceImportCatalogJobInput(input), idempotencyKey(request))
            : await jobService.createTranslationJob(input, idempotencyKey(request));
          writeJson(response, result.created ? 201 : 200, result.job);
        });
        return;
      }
    }

    const jobMatch = /^\/api\/v1\/jobs\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && jobMatch) {
      const jobId = decodePathParameter(response, jobMatch[1]);
      if (jobId === undefined) return;
      await handle(response, jobId, async () => writeJson(response, 200, jobService.getJobDetail({ novelId: queryValue(searchParams, 'novelId'), jobId })));
      return;
    }

    const jobControlMatch = /^\/api\/v1\/jobs\/([^/]+)\/(pause|resume)$/.exec(pathname);
    if (method === 'POST' && jobControlMatch) {
      const jobId = decodePathParameter(response, jobControlMatch[1]);
      if (jobId === undefined) return;
      const action = jobControlMatch[2];
      await handle(response, jobId, async () => {
        const input = { novelId: queryValue(searchParams, 'novelId'), jobId };
        const job = action === 'pause' ? jobService.pause(input) : await jobService.resume(input);
        writeJson(response, 200, job);
      });
      return;
    }

    const novelMatch = /^\/api\/v1\/novels\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && novelMatch) {
      const novelId = decodePathParameter(response, novelMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, libraryService.getNovel(novelId)));
      return;
    }

    const sourceCatalogCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/source-catalogs$/.exec(pathname);
    if (sourceCatalogCollectionMatch) {
      const novelId = decodePathParameter(response, sourceCatalogCollectionMatch[1]);
      if (novelId === undefined) return;
      if (method === 'GET') {
        await handle(response, novelId, async () => writeJson(response, 200, {
          items: repositories.catalogs.listSnapshotsWithProgress(novelId).map(sourceCatalogSummary)
        }));
        return;
      }
      if (method === 'POST') {
        await handle(response, novelId, async () => {
          const result = await sourceCatalogService.discoverCatalogSnapshot({
            novelId,
            ...sourceCatalogInput(await readObject(request))
          });
          const summary = repositories.catalogs.listSnapshotsWithProgress(novelId).find((catalog) => catalog.id === result.snapshot.catalog.id);
          writeJson(response, result.created ? 201 : 200, sourceCatalogSummary(summary));
        });
        return;
      }
    }

    const sourceCatalogMatch = /^\/api\/v1\/novels\/([^/]+)\/source-catalogs\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && sourceCatalogMatch) {
      const novelId = decodePathParameter(response, sourceCatalogMatch[1]);
      if (novelId === undefined) return;
      const catalogId = decodePathParameter(response, sourceCatalogMatch[2]);
      if (catalogId === undefined) return;
      await handle(response, catalogId, async () => {
        const snapshot = repositories.catalogs.getSnapshot(novelId, catalogId);
        const summary = repositories.catalogs.listSnapshotsWithProgress(novelId).find((catalog) => catalog.id === catalogId);
        writeJson(response, 200, sourceCatalogDetail(snapshot, summary));
      });
      return;
    }

    const sourceIdentityCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/source-identities$/.exec(pathname);
    if (sourceIdentityCollectionMatch) {
      const novelId = decodePathParameter(response, sourceIdentityCollectionMatch[1]);
      if (novelId === undefined) return;
      if (method === 'GET') {
        await handle(response, novelId, async () => writeJson(response, 200, {
          items: repositories.sourceIdentities.list(novelId).map(sourceIdentityResource)
        }));
        return;
      }
      if (method === 'POST') {
        await handle(response, novelId, async () => {
          const identity = repositories.sourceIdentities.create({
            novelId,
            ...sourceIdentityInput(await readObject(request))
          });
          writeJson(response, 201, sourceIdentityResource(identity));
        });
        return;
      }
    }

    const sourceIdentityMatch = /^\/api\/v1\/novels\/([^/]+)\/source-identities\/([^/]+)$/.exec(pathname);
    if (method === 'DELETE' && sourceIdentityMatch) {
      const novelId = decodePathParameter(response, sourceIdentityMatch[1]);
      if (novelId === undefined) return;
      const identityId = decodePathParameter(response, sourceIdentityMatch[2]);
      if (identityId === undefined) return;
      await handle(response, identityId, async () => {
        repositories.sourceIdentities.remove({ novelId, identityId });
        response.writeHead(204);
        response.end();
      });
      return;
    }

    const sourceResolutionCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/source-resolutions$/.exec(pathname);
    if (sourceResolutionCollectionMatch) {
      const novelId = decodePathParameter(response, sourceResolutionCollectionMatch[1]);
      if (novelId === undefined) return;
      if (method === 'GET') {
        await handle(response, novelId, async () => {
          const resolutions = new Map(repositories.resolutions.listResolutions(novelId).map((resolution) => [resolution.attemptId, resolution]));
          const items = repositories.resolutions.listAttempts(novelId)
            .slice(0, 100)
            .map((attempt) => sourceResolutionSummary({ attempt, resolution: resolutions.get(attempt.id) ?? null }));
          writeJson(response, 200, { items });
        });
        return;
      }
      if (method === 'POST') {
        await handle(response, novelId, async () => {
          idempotencyKey(request);
          const result = await sourceResolutionService.resolveNovelPingChapter({
            novelId,
            ...sourceResolutionInput(await readObject(request))
          });
          if (result.attempt.state === 'failed') {
            if (result.attempt.errorCode === 'source_fetch_failed') {
              throw new SourceFetchError('Source resolution provider could not be fetched');
            }
            throw new Error('Source resolution provider failed');
          }
          writeJson(response, result.replayed ? 200 : 201, sourceResolutionDetail(
            result,
            sourceResolutionIsImportEligible(repositories, novelId, result.attempt.id)
          ));
        });
        return;
      }
    }

    const sourceResolutionMatch = /^\/api\/v1\/novels\/([^/]+)\/source-resolutions\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && sourceResolutionMatch) {
      const novelId = decodePathParameter(response, sourceResolutionMatch[1]);
      if (novelId === undefined) return;
      const attemptId = decodePathParameter(response, sourceResolutionMatch[2]);
      if (attemptId === undefined) return;
      await handle(response, attemptId, async () => {
        const detail = repositories.resolutions.getAttempt(novelId, attemptId);
        writeJson(response, 200, sourceResolutionDetail(
          detail,
          sourceResolutionIsImportEligible(repositories, novelId, attemptId)
        ));
      });
      return;
    }

    const sourceResolutionImportMatch = /^\/api\/v1\/novels\/([^/]+)\/source-resolutions\/([^/]+)\/catalog-import$/.exec(pathname);
    if (method === 'POST' && sourceResolutionImportMatch) {
      const novelId = decodePathParameter(response, sourceResolutionImportMatch[1]);
      if (novelId === undefined) return;
      const attemptId = decodePathParameter(response, sourceResolutionImportMatch[2]);
      if (attemptId === undefined) return;
      await handle(response, attemptId, async () => {
        const target = sourceResolutionImportTarget(repositories, novelId, attemptId);
        const result = await jobService.createSourceImportCatalogJob({
          novelId,
          type: 'source_import_catalog',
          target
        }, idempotencyKey(request));
        writeJson(response, result.created ? 201 : 200, result.job);
      });
      return;
    }

    const exportCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/exports$/.exec(pathname);
    if (exportCollectionMatch) {
      const novelId = decodePathParameter(response, exportCollectionMatch[1]);
      if (novelId === undefined) return;
      if (method === 'GET') {
        await handle(response, novelId, async () => writeJson(response, 200, { items: repositories.exports.listExports(novelId) }));
        return;
      }
      if (method === 'POST') {
        await handle(response, novelId, async () => {
          const input = await readObject(request);
          const result = await jobService.createEpubExport({ novelId, selection: input.selection }, idempotencyKey(request));
          writeJson(response, result.created ? 201 : 200, { export: result.export, job: result.job });
        });
        return;
      }
    }

    const exportMatch = /^\/api\/v1\/novels\/([^/]+)\/exports\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && exportMatch) {
      const novelId = decodePathParameter(response, exportMatch[1]);
      if (novelId === undefined) return;
      const exportId = decodePathParameter(response, exportMatch[2]);
      if (exportId === undefined) return;
      await handle(response, exportId, async () => writeJson(response, 200, repositories.exports.getExportSnapshot({ novelId, exportId })));
      return;
    }

    const downloadMatch = /^\/api\/v1\/novels\/([^/]+)\/exports\/([^/]+)\/download$/.exec(pathname);
    if (method === 'GET' && downloadMatch) {
      const novelId = decodePathParameter(response, downloadMatch[1]);
      if (novelId === undefined) return;
      const exportId = decodePathParameter(response, downloadMatch[2]);
      if (exportId === undefined) return;
      await handle(response, exportId, async () => writeDownload(response, await epubBuilder.openDownload({ novelId, exportId }), exportId));
      return;
    }

    const chapterCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/chapters$/.exec(pathname);
    if (method === 'GET' && chapterCollectionMatch) {
      const novelId = decodePathParameter(response, chapterCollectionMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, {
        items: repositories.chapters.findChapters(novelId, { query: searchParams.get('q') ?? '', limit: Number(searchParams.get('limit') ?? 20) })
      }));
      return;
    }
    if (method === 'POST' && chapterCollectionMatch) {
      const novelId = decodePathParameter(response, chapterCollectionMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 201, libraryService.recordChapter(novelId, await readJson(request))));
      return;
    }

    const sourceChapterCollectionMatch = /^\/api\/v1\/novels\/([^/]+)\/source-chapters$/.exec(pathname);
    if (method === 'POST' && sourceChapterCollectionMatch) {
      const novelId = decodePathParameter(response, sourceChapterCollectionMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => {
        const { created, sourceChapter } = await libraryService.importSourceChapter(novelId, await readJson(request));
        writeJson(response, created ? 201 : 200, sourceChapter);
      });
      return;
    }

    const chapterMatch = /^\/api\/v1\/novels\/([^/]+)\/chapters\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && chapterMatch) {
      const novelId = decodePathParameter(response, chapterMatch[1]);
      if (novelId === undefined) return;
      const chapterNumber = decodePathParameter(response, chapterMatch[2]);
      if (chapterNumber === undefined) return;
      await handle(response, (error) => chapterResourceId(error, novelId, chapterNumber), async () => writeJson(response, 200, libraryService.getReaderChapter(novelId, chapterNumber)));
      return;
    }

    const translationMatch = /^\/api\/v1\/novels\/([^/]+)\/chapters\/([^/]+)\/translations$/.exec(pathname);
    if (method === 'POST' && translationMatch) {
      const novelId = decodePathParameter(response, translationMatch[1]);
      if (novelId === undefined) return;
      const chapterNumber = decodePathParameter(response, translationMatch[2]);
      if (chapterNumber === undefined) return;
      await handle(response, (error) => chapterResourceId(error, novelId, chapterNumber), async () => {
        writeJson(response, 201, await translationService.translateChapter({ novelId, chapterNumber: Number(chapterNumber) }));
      });
      return;
    }

    const feedbackCheckMatch = /^\/api\/v1\/novels\/([^/]+)\/chapters\/([^/]+)\/feedback-checks$/.exec(pathname);
    if (method === 'POST' && feedbackCheckMatch) {
      const novelId = decodePathParameter(response, feedbackCheckMatch[1]);
      if (novelId === undefined) return;
      const chapterNumber = decodePathParameter(response, feedbackCheckMatch[2]);
      if (chapterNumber === undefined) return;
      await handle(response, (error) => chapterResourceId(error, novelId, chapterNumber), async () => {
        writeJson(response, 200, await feedbackVerificationService.checkFeedback({ ...await readObject(request), novelId, chapterNumber }));
      });
      return;
    }

    const contextMatch = /^\/api\/v1\/novels\/([^/]+)\/chapters\/([^/]+)\/context$/.exec(pathname);
    if ((method === 'GET' || method === 'POST') && contextMatch) {
      const novelId = decodePathParameter(response, contextMatch[1]);
      if (novelId === undefined) return;
      const chapterNumber = decodePathParameter(response, contextMatch[2]);
      if (chapterNumber === undefined) return;
      await handle(response, (error) => chapterResourceId(error, novelId, chapterNumber), async () => {
        writeJson(response, 200, method === 'GET'
          ? novelContextService.getContext({ novelId, chapterNumber })
          : novelContextService.startContext({ novelId, chapterNumber }));
      });
      return;
    }

    const translationSettingsMatch = /^\/api\/v1\/novels\/([^/]+)\/translation-settings$/.exec(pathname);
    if ((method === 'GET' || method === 'PATCH') && translationSettingsMatch) {
      const novelId = decodePathParameter(response, translationSettingsMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, method === 'GET'
        ? translationSettings.get(novelId)
        : translationSettings.update(novelId, await readObject(request))));
      return;
    }

    const memoryMatch = /^\/api\/v1\/novels\/([^/]+)\/verified-memory$/.exec(pathname);
    if (method === 'GET' && memoryMatch) {
      const novelId = decodePathParameter(response, memoryMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, { items: repositories.memory.listVerifiedMemoryEntries(novelId) }));
      return;
    }

    const progressMatch = /^\/api\/v1\/novels\/([^/]+)\/reading-progress$/.exec(pathname);
    if (method === 'PATCH' && progressMatch) {
      const novelId = decodePathParameter(response, progressMatch[1]);
      if (novelId === undefined) return;
      await handle(response, novelId, async () => writeJson(response, 200, {
        readingProgress: libraryService.setReadingProgress(novelId, await readJson(request))
      }));
      return;
    }

    writeJson(response, 404, errorBody('not_found', 'Route not found', false));
  };
}
