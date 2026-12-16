const library = document.querySelector('#library');
const novelForm = document.querySelector('#novel-form');
const novelTitle = document.querySelector('#novel-title');
const libraryStatus = document.querySelector('#library-status');
const novelList = document.querySelector('#novel-list');
const reader = document.querySelector('#reader');
const chapterNumber = document.querySelector('#chapter-number');
const chapterTitle = document.querySelector('#chapter-title');
const chapterText = document.querySelector('#chapter-text');
const translationStatus = document.querySelector('#translation-status');
const translating = document.querySelector('#translating');
const translatingStatus = document.querySelector('#translating-status');
const translatingRetry = document.querySelector('#translating-retry');
const reportTranslation = document.querySelector('#report-translation');
const feedbackForm = document.querySelector('#feedback-form');
const feedbackText = document.querySelector('#feedback-text');
const feedbackPick = document.querySelector('#feedback-pick');
const feedbackClearPicks = document.querySelector('#feedback-clear-picks');
const feedbackPicked = document.querySelector('#feedback-picked');
const feedbackSubmit = document.querySelector('#feedback-submit');
const pickBar = document.querySelector('#pick-bar');
const pickBarStatus = document.querySelector('#pick-bar-status');
const feedbackStatus = document.querySelector('#feedback-status');
const readerStatus = document.querySelector('#reader-status');
const workspace = document.querySelector('#translation-workspace');
const workspaceTitle = document.querySelector('#workspace-title');
const chapterRanges = document.querySelector('#chapter-ranges');
const workspaceForm = document.querySelector('#workspace-form');
const workspaceFrom = document.querySelector('#workspace-from');
const workspaceTo = document.querySelector('#workspace-to');
const translationModel = document.querySelector('#translation-model');
const translationModelStatus = document.querySelector('#translation-model-status');
const queueTranslation = document.querySelector('#queue-translation');
const createEpub = document.querySelector('#create-epub');
const workspaceStatus = document.querySelector('#workspace-status');
const workspaceJob = document.querySelector('#workspace-job');
const workspaceJobStatus = document.querySelector('#workspace-job-status');
const workspaceJobControl = document.querySelector('#workspace-job-control');
const workspaceExport = document.querySelector('#workspace-export');
const workspaceExportStatus = document.querySelector('#workspace-export-status');
const workspaceExportDownload = document.querySelector('#workspace-export-download');
const sourceCatalogForm = document.querySelector('#source-catalog-form');
const sourceBookUrl = document.querySelector('#source-book-url');
const discoverSourceCatalog = document.querySelector('#discover-source-catalog');
const sourceCatalog = document.querySelector('#source-catalog');
const sourceCatalogStatus = document.querySelector('#source-catalog-status');
const importSourceCatalog = document.querySelector('#import-source-catalog');
const sourceImportJob = document.querySelector('#source-import-job');
const sourceImportJobStatus = document.querySelector('#source-import-job-status');
const sourceImportJobControl = document.querySelector('#source-import-job-control');
const sourceResolutionForm = document.querySelector('#source-resolution-form');
const novelPingChapterUrl = document.querySelector('#novelping-chapter-url');
const resolveSource = document.querySelector('#resolve-source');
const sourceResolutionStatus = document.querySelector('#source-resolution-status');
const importResolvedSource = document.querySelector('#import-resolved-source');
const sourceIdentityForm = document.querySelector('#source-identity-form');
const sourceIdentityBookUrl = document.querySelector('#source-identity-book-url');
const sourceIdentityTitle = document.querySelector('#source-identity-title');
const sourceIdentityTitleAliases = document.querySelector('#source-identity-title-aliases');
const sourceIdentityAuthor = document.querySelector('#source-identity-author');
const sourceIdentityAuthorAliases = document.querySelector('#source-identity-author-aliases');
const sourceIdentityChapterAliases = document.querySelector('#source-identity-chapter-aliases');
const addSourceIdentity = document.querySelector('#add-source-identity');
const sourceIdentityEditor = document.querySelector('#source-identity-editor');
const sourceIdentitiesStatus = document.querySelector('#source-identities-status');
const sourceIdentityList = document.querySelector('#source-identity-list');
const sourceChapterImport = document.querySelector('#source-chapter-import');
const sourceChapterImportForm = document.querySelector('#source-chapter-import-form');
const sourceChapterUrl = document.querySelector('#source-chapter-url');
const sourceChapterNumber = document.querySelector('#source-chapter-number');
const importSourceChapter = document.querySelector('#import-source-chapter');
const sourceChapterImportStatus = document.querySelector('#source-chapter-import-status');

const sourceUpdate = document.querySelector('#source-update');
const sourceUpdateStatus = document.querySelector('#source-update-status');
const checkUpdates = document.querySelector('#check-updates');
const home = document.querySelector('#home');
const settings = document.querySelector('#settings');
const settingsTitle = document.querySelector('#settings-title');
const settingsPrompt = document.querySelector('#settings-prompt');
const homeStatus = document.querySelector('#home-status');
const continueReading = document.querySelector('#continue-reading');
const libraryFilters = document.querySelector('#library-filters');
const librarySearch = document.querySelector('#library-search');
const filterStatus = document.querySelector('#filter-status');
const filterTag = document.querySelector('#filter-tag');
const filterLanguage = document.querySelector('#filter-language');
const librarySort = document.querySelector('#library-sort');
const shelves = document.querySelector('#shelves');
const allBookmarkList = document.querySelector('#all-bookmark-list');
const novelBookmarks = document.querySelector('#novel-bookmarks');
const novelBookmarkList = document.querySelector('#novel-bookmark-list');
const chapterEnd = document.querySelector('.chapter-navigation-end');

const shelfNames = { reading: 'Reading', plan_to_read: 'Plan to read', on_hold: 'On hold', completed: 'Completed', dropped: 'Dropped' };
let shelfItems = [];
let homeToken = 0;
let searchTimer = null;
let positionTimer = null;
let readTimer = null;
let progressQueue = Promise.resolve();
history.scrollRestoration = 'manual';

let novels = [];
let currentChapter = null;
let workspacePoll = null;
let workspaceToken = 0;
let workspaceCatalogProgress = null;
let translationModelRefreshToken = 0;
let workspaceResolution = null;
let sourceIdentityRefreshToken = 0;
let sourceChapterImportToken = 0;

const activeStates = new Set(['queued', 'running', 'retrying']);

function readerState() {
  const query = new URLSearchParams(window.location.search);
  const novelId = query.get('novel');
  const chapter = Number(query.get('chapter'));
  return novelId && Number.isSafeInteger(chapter) && chapter > 0 ? { novelId, chapter } : null;
}

function catalogBookUrl(value) {
  const url = value.trim();
  const match = /^https:\/\/www\.kujiang\.com\/book\/([1-9]\d*)(?:\/[1-9]\d*)?$/.exec(url);
  return match ? `https://www.kujiang.com/book/${match[1]}` : url;
}

function isIqiyiChapterUrl(value) {
  return /^https:\/\/wenxue\.iqiyi\.com\/book\/reader-[a-z0-9]+-[a-z0-9]+\.html(?:[?#].*)?$/i.test(value);
}

// A chapter opened from a search result is looked at without moving the saved place.
const peeking = () => new URLSearchParams(window.location.search).has('peek');
const inSettings = () => new URLSearchParams(window.location.search).get('view') === 'settings';
function setReaderState(novelId, chapter, { replace = false, peek = false, settings = false } = {}) { window.history[replace ? 'replaceState' : 'pushState']({}, '', `/?${new URLSearchParams({ novel: novelId, chapter: String(chapter), ...(peek ? { peek: '1' } : {}), ...(settings ? { view: 'settings' } : {}) })}`); }

async function request(path, options) {
  const response = await fetch(path, options);
  if (response.ok) return response.status === 204 ? null : response.json();
  const body = await response.json().catch(() => null);
  const error = new Error(body?.error?.message || 'The library could not be updated.');
  error.retryable = body?.error?.retryable === true;
  throw error;
}

function stopWorkspacePolling() {
  if (workspacePoll !== null) window.clearTimeout(workspacePoll);
  workspacePoll = null;
}

function setWorkspaceStatus(message, { error = false } = {}) {
  workspaceStatus.setAttribute('role', error ? 'alert' : 'status');
  workspaceStatus.textContent = message;
}

function clearWorkspaceStatus() {
  workspaceStatus.setAttribute('role', 'status');
  workspaceStatus.textContent = '';
}

function setSourceResolutionStatus(message, { error = false } = {}) {
  sourceResolutionStatus.setAttribute('role', error ? 'alert' : 'status');
  sourceResolutionStatus.textContent = message;
}

function clearSourceResolution() {
  workspaceResolution = null;
  importResolvedSource.hidden = true;
  importResolvedSource.disabled = false;
  setSourceResolutionStatus('');
}

function setSourceIdentitiesStatus(message, { error = false } = {}) {
  sourceIdentitiesStatus.setAttribute('role', error ? 'alert' : 'status');
  sourceIdentitiesStatus.textContent = message;
}

function clearSourceIdentities() {
  sourceIdentityRefreshToken += 1;
  sourceIdentityForm.reset();
  sourceIdentityEditor.open = false;
  sourceIdentityList.replaceChildren();
  addSourceIdentity.disabled = false;
  setSourceIdentitiesStatus('');
}

function setSourceChapterImportStatus(message, { error = false } = {}) {
  sourceChapterImportStatus.setAttribute('role', error ? 'alert' : 'status');
  sourceChapterImportStatus.textContent = message;
}

function hideSourceChapterImport() {
  sourceChapterImportToken += 1;
  sourceChapterImport.hidden = true;
  sourceChapterImportForm.reset();
  sourceChapterImport.open = false;
  importSourceChapter.disabled = false;
  setSourceChapterImportStatus('');
}

function showSourceChapterImport(chapterNumberValue, { open = false } = {}) {
  sourceChapterImportToken += 1;
  sourceChapterImport.hidden = false;
  sourceChapterImportForm.reset();
  sourceChapterNumber.value = chapterNumberValue === null ? '' : String(chapterNumberValue);
  sourceChapterImport.open = open;
  importSourceChapter.disabled = false;
  setSourceChapterImportStatus('');
}

function sourceChapterImportStillSelected(novelId, token) {
  return sourceChapterImportToken === token && readerState()?.novelId === novelId;
}

function hideWorkspace() {
  settingsPrompt.hidden = true;
  sourceUpdate.hidden = true;
  sourceUpdateStatus.textContent = '';
  workspaceToken += 1;
  translationModelRefreshToken += 1;
  stopWorkspacePolling();
  hideSourceChapterImport();
  workspace.hidden = true;
  workspaceJob.hidden = true;
  workspaceExport.hidden = true;
  workspaceExportDownload.hidden = true;
  sourceCatalog.hidden = true;
  sourceImportJob.hidden = true;
  workspaceCatalogProgress = null;
  clearSourceResolution();
  clearSourceIdentities();
  clearWorkspaceStatus();
  translationModel.replaceChildren(Object.assign(document.createElement('option'), { textContent: 'Loading local models' }));
  translationModel.disabled = true;
  translationModelStatus.textContent = '';
}

function rangeSelection() {
  const from = Number(workspaceFrom.value);
  const to = Number(workspaceTo.value);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
    throw new Error('Choose a valid chapter range.');
  }
  return { startChapterNumber: from, endChapterNumber: to };
}

function workspaceStillSelected(novelId, token) {
  return workspaceToken === token && readerState()?.novelId === novelId;
}

async function refreshTranslationModels(novelId, token = workspaceToken) {
  const refreshToken = ++translationModelRefreshToken;
  translationModel.disabled = true;
  translationModel.replaceChildren(Object.assign(document.createElement('option'), { textContent: 'Loading local models' }));
  translationModelStatus.textContent = 'Checking local Ollama models.';
  try {
    const { items, defaultModel } = await request('/api/v1/translation-models');
    if (!workspaceStillSelected(novelId, token) || refreshToken !== translationModelRefreshToken) return;
    translationModel.replaceChildren(...items.map((model) => Object.assign(document.createElement('option'), { value: model, textContent: model })));
    translationModel.dataset.defaultModel = defaultModel ?? '';
    const preferred = novelModel.dataset.saved || defaultModel;
    translationModel.value = items.includes(preferred) ? preferred : items[0] ?? '';
    translationModel.disabled = items.length === 0;
    translationModelStatus.textContent = items.length === 0
      ? 'No local Ollama models are installed.'
      : `${items.length} local Ollama model${items.length === 1 ? '' : 's'} available.`;
  } catch (error) {
    if (!workspaceStillSelected(novelId, token) || refreshToken !== translationModelRefreshToken) return;
    translationModel.replaceChildren(Object.assign(document.createElement('option'), { textContent: 'Local models unavailable' }));
    translationModel.disabled = true;
    translationModelStatus.textContent = error.message;
  }
}

// The ranges panel is closed day to day, so its title says when a job there is running or paused, and a running job
// opens it.
const rangeJobs = { translation: null, source: null };
function noteRangeJob(kind, state) {
  const started = activeStates.has(state) && !activeStates.has(rangeJobs[kind]);
  rangeJobs[kind] = state ?? null;
  const notes = [['translation', 'translation'], ['source', 'source import']]
    .filter(([key]) => rangeJobs[key] === 'paused' || activeStates.has(rangeJobs[key]))
    .map(([key, label]) => `${label} ${rangeJobs[key] === 'paused' ? 'paused' : 'running'}`);
  document.querySelector('#chapter-ranges-state').textContent = notes.length ? ` (${notes.join(', ')})` : '';
  if (started) chapterRanges.open = true;
}

function renderWorkspaceJob(job) {
  noteRangeJob('translation', job?.state);
  if (!job) {
    workspaceJob.hidden = true;
    return;
  }
  workspaceJob.hidden = false;
  const attempts = job.attemptCount === 1 ? '1 attempt' : `${job.attemptCount} attempts`;
  workspaceJobStatus.textContent = `Translation is ${job.state} after ${attempts}.`;
  const controllable = activeStates.has(job.state) || job.state === 'paused';
  workspaceJobControl.hidden = !controllable;
  if (controllable) workspaceJobControl.textContent = job.state === 'paused' ? 'Resume translation' : 'Pause translation';
  workspaceJobControl.dataset.jobId = job.id;
  workspaceJobControl.dataset.action = job.state === 'paused' ? 'resume' : 'pause';
}

function renderWorkspaceExport(exportItem, novelId) {
  if (!exportItem) {
    workspaceExport.hidden = true;
    return;
  }
  workspaceExport.hidden = false;
  workspaceExportStatus.textContent = `EPUB is ${exportItem.state}.`;
  const available = exportItem.state === 'available';
  workspaceExportDownload.hidden = !available;
  if (available) workspaceExportDownload.href = `/api/v1/novels/${encodeURIComponent(novelId)}/exports/${encodeURIComponent(exportItem.id)}/download`;
}

const SITE_NAMES = { kujiang: 'Kujiang', iqiyi: 'iQiyi', piaotia: 'Piaotia' };
const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;

function renderSourceCatalog(catalog, detail, job) {
  if (!catalog) {
    sourceCatalog.hidden = true;
    return;
  }
  sourceCatalog.hidden = false;
  sourceCatalogStatus.textContent = `${SITE_NAMES[catalog.site] ?? catalog.site} catalog ready: ${count(catalog.entryCount, 'source chapter')}, ${catalog.importedEntryCount} imported.`;
  const complete = catalog.importedEntryCount >= catalog.entryCount;
  const importedFromResolution = workspaceResolution?.catalogId === catalog.id;
  importSourceCatalog.hidden = importedFromResolution;
  if (importedFromResolution && job) importResolvedSource.hidden = true;
  importSourceCatalog.disabled = complete;
  importSourceCatalog.textContent = complete ? 'Source chapters imported' : 'Import source chapters';
  noteRangeJob('source', job?.state);
  if (!job) {
    sourceImportJob.hidden = true;
    return;
  }
  sourceImportJob.hidden = false;
  const entry = detail?.entries.find((item) => item.id === job.currentCatalogEntryId);
  // The attempt count grows with every chapter, so it only means something while a chapter is being retried.
  const attempts = job.state === 'retrying' ? ` after ${count(job.attemptCount, 'attempt')}` : '';
  const current = entry ? ` Current source chapter ${entry.ordinal}.` : '';
  const reason = job.lastErrorMessage && (job.state === 'retrying' || job.state === 'paused') ? ` ${job.lastErrorMessage}` : '';
  sourceImportJobStatus.textContent = `Source import is ${job.state}${attempts}. ${catalog.importedEntryCount} of ${catalog.entryCount} imported.${current}${reason}`;
  const controllable = activeStates.has(job.state) || job.state === 'paused';
  sourceImportJobControl.hidden = !controllable;
  if (controllable) sourceImportJobControl.textContent = job.state === 'paused' ? 'Resume source import' : 'Pause source import';
  sourceImportJobControl.dataset.jobId = job.id;
  sourceImportJobControl.dataset.action = job.state === 'paused' ? 'resume' : 'pause';
}

function currentSourceResolution(items) {
  return items.find((item) => item.state === 'resolved' && item.acceptedSource) ?? items[0] ?? null;
}

function renderSourceResolution(detail) {
  workspaceResolution = null;
  importResolvedSource.hidden = true;
  if (!detail) {
    setSourceResolutionStatus('');
    return;
  }
  if (detail.state === 'resolved' && detail.importEligible && detail.acceptedSource) {
    const candidate = detail.candidates.find((item) => item.id === detail.selectedCandidateId);
    const sourceTitle = candidate?.metadata?.novelTitle ?? 'source catalog';
    setSourceResolutionStatus(`Source resolved: ${sourceTitle}, Chapter ${detail.evidence.chapterNumber}.`);
    workspaceResolution = { id: detail.id, catalogId: detail.acceptedSource.catalogId };
    importResolvedSource.hidden = false;
    return;
  }
  if (detail.state === 'unresolved') {
    setSourceResolutionStatus('No verified source match was found.');
    return;
  }
  setSourceResolutionStatus('This source check is temporarily unavailable. You can try again.', { error: true });
}

function renderSourceIdentities(items) {
  sourceIdentityList.replaceChildren(...items.map((identity) => {
    const item = document.createElement('li');
    item.className = 'source-identity';
    const title = document.createElement('span');
    title.textContent = identity.novelTitle;
    const link = document.createElement('a');
    link.href = identity.canonicalBookUrl;
    link.textContent = identity.canonicalBookUrl;
    const author = identity.author ? document.createElement('span') : null;
    if (author) author.textContent = identity.author;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.dataset.sourceIdentityId = identity.id;
    remove.setAttribute('aria-label', `Remove trusted source identity ${identity.novelTitle}`);
    remove.textContent = 'Remove';
    item.append(title, link);
    if (author) item.append(author);
    item.append(remove);
    return item;
  }));
}

async function refreshSourceIdentities(novelId, token = workspaceToken) {
  const refreshToken = ++sourceIdentityRefreshToken;
  try {
    const { items } = await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-identities`);
    if (!workspaceStillSelected(novelId, token) || refreshToken !== sourceIdentityRefreshToken) return;
    renderSourceIdentities(items);
  } catch (error) {
    if (workspaceStillSelected(novelId, token) && refreshToken === sourceIdentityRefreshToken) setSourceIdentitiesStatus(error.message, { error: true });
  }
}

async function refreshSourceResolution(novelId, token = workspaceToken) {
  const identitiesRefresh = refreshSourceIdentities(novelId, token);
  try {
    const { items } = await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-resolutions`);
    const resolution = currentSourceResolution(items);
    const detail = resolution ? await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-resolutions/${encodeURIComponent(resolution.id)}`) : null;
    if (!workspaceStillSelected(novelId, token)) return;
    renderSourceResolution(detail);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) {
      workspaceResolution = null;
      importResolvedSource.hidden = true;
      setSourceResolutionStatus('This source check is temporarily unavailable. You can try again.', { error: true });
    }
  } finally {
    await identitiesRefresh;
  }
}

async function refreshCurrentChapterNavigation(novelId, token) {
  const chapter = currentChapter;
  if (!chapter || !workspaceStillSelected(novelId, token)) return;
  const refreshed = await request(`/api/v1/novels/${encodeURIComponent(novelId)}/chapters/${chapter.chapterNumber}`);
  if (!workspaceStillSelected(novelId, token) || currentChapter?.chapterNumber !== chapter.chapterNumber) return;
  currentChapter = { ...currentChapter, previousChapterNumber: refreshed.previousChapterNumber, nextChapterNumber: refreshed.nextChapterNumber };
  setNavigationAvailability(currentChapter);
}

function scheduleWorkspaceRefresh(novelId, token) {
  stopWorkspacePolling();
  workspacePoll = window.setTimeout(() => {
    workspacePoll = null;
    void refreshWorkspace(novelId, token);
  }, 1_000);
}

async function refreshWorkspace(novelId, token = workspaceToken) {
  const resolutionRefresh = refreshSourceResolution(novelId, token);
  try {
    const [jobs, exports, catalogs] = await Promise.all([
      request(`/api/v1/jobs?novelId=${encodeURIComponent(novelId)}`),
      request(`/api/v1/novels/${encodeURIComponent(novelId)}/exports`),
      request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-catalogs`)
    ]);
    if (!workspaceStillSelected(novelId, token)) return;
    await resolutionRefresh;
    if (!workspaceStillSelected(novelId, token)) return;
    const translationJobs = jobs.items.filter((job) => job.type === 'translate_chapters');
    const sourceImportJobs = jobs.items.filter((job) => job.type === 'source_import_catalog');
    const translationJob = translationJobs.find((job) => activeStates.has(job.state) || job.state === 'paused') ?? translationJobs[0];
    const sourceImport = sourceImportJobs.find((job) => activeStates.has(job.state) || job.state === 'paused') ?? sourceImportJobs[0];
    const currentCatalog = catalogs.items.find((catalog) => catalog.id === sourceImport?.target.catalogId) ?? catalogs.items[0];
    const detail = currentCatalog ? await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-catalogs/${encodeURIComponent(currentCatalog.id)}`) : null;
    if (!workspaceStillSelected(novelId, token)) return;
    const exportItem = exports.items.find((item) => activeStates.has(item.state) || item.state === 'building') ?? exports.items[0];
    renderWorkspaceJob(translationJob);
    renderWorkspaceExport(exportItem, novelId);
    renderSourceCatalog(currentCatalog, detail, sourceImport);
    sourceUpdate.hidden = !currentCatalog;
    if (!currentChapter && currentCatalog?.importedEntryCount > 0) {
      setReaderState(novelId, 1, { replace: true });
      await showChapter(novelId, 1);
      return;
    }
    const progressChanged = currentCatalog && (workspaceCatalogProgress?.id !== currentCatalog.id || workspaceCatalogProgress.importedEntryCount !== currentCatalog.importedEntryCount);
    workspaceCatalogProgress = currentCatalog && { id: currentCatalog.id, importedEntryCount: currentCatalog.importedEntryCount };
    if (progressChanged) void refreshCurrentChapterNavigation(novelId, token).catch(() => {});
    const hasActiveWork = Boolean(
      translationJobs.some((job) => activeStates.has(job.state)) ||
      sourceImportJobs.some((job) => activeStates.has(job.state)) ||
      exports.items.some((item) => activeStates.has(item.state) || item.state === 'building')
    );
    if (hasActiveWork) scheduleWorkspaceRefresh(novelId, token);
    else stopWorkspacePolling();
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) setWorkspaceStatus(error.message, { error: true });
  }
}

function showWorkspace(chapter, { setup = false } = {}) {
  workspaceToken += 1;
  const token = workspaceToken;
  stopWorkspacePolling();
  workspace.hidden = false;
  workspaceTitle.textContent = setup ? 'Set up this novel' : 'Chapter ranges, EPUB and sources';
  // Day-to-day reading needs none of this; a novel with no chapters yet is set up from here.
  chapterRanges.open = setup;
  noteRangeJob('translation', null);
  noteRangeJob('source', null);
  workspaceForm.hidden = !chapter.hasSourceProvenance;
  sourceCatalogForm.hidden = !chapter.hasSourceProvenance;
  workspaceFrom.value = String(chapter.chapterNumber);
  workspaceTo.value = String(chapter.chapterNumber);
  workspaceJob.hidden = true;
  workspaceExport.hidden = true;
  workspaceExportDownload.hidden = true;
  sourceCatalog.hidden = true;
  sourceImportJob.hidden = true;
  importSourceCatalog.hidden = false;
  discoverSourceCatalog.disabled = false;
  importSourceCatalog.disabled = false;
  sourceImportJobControl.disabled = false;
  resolveSource.disabled = false;
  showSourceChapterImport(setup ? chapter.chapterNumber : chapter.nextChapterNumber === null ? chapter.chapterNumber + 1 : null, { open: setup });
  workspaceCatalogProgress = null;
  translationModelRefreshToken += 1;
  translationModel.replaceChildren(Object.assign(document.createElement('option'), { textContent: 'Loading local models' }));
  translationModel.disabled = true;
  translationModelStatus.textContent = '';
  clearSourceResolution();
  clearSourceIdentities();
  clearWorkspaceStatus();
  if (chapter.hasSourceProvenance) {
    void refreshTranslationModels(chapter.novelId, token);
    void refreshWorkspace(chapter.novelId, token);
  }
  else void refreshSourceResolution(chapter.novelId, token);
}

function setNavigationAvailability(chapter) {
  for (const button of reader.querySelectorAll('[data-direction]')) {
    button.disabled = !chapter || (button.dataset.direction === 'previous' ? chapter.previousChapterNumber === null : chapter.nextChapterNumber === null);
  }
}

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function jsonRequest(path, method, body) {
  return request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

const novelPath = (novelId) => `/api/v1/novels/${encodeURIComponent(novelId)}`;

function stopTracking() {
  window.clearTimeout(positionTimer);
  window.clearTimeout(readTimer);
  positionTimer = null;
}

function showView(view) {
  home.hidden = view !== 'home';
  reader.hidden = view !== 'reader';
  settings.hidden = view !== 'settings';
}

// Saves run one at a time so an older position can never land after a newer one.
function saveProgress(novelId, body) {
  const saved = progressQueue.then(() => jsonRequest(`${novelPath(novelId)}/reading-progress`, 'PATCH', body));
  progressQueue = saved.catch(() => {});
  return saved.then(({ readingProgress }) => {
    const novel = novels.find((item) => item.id === novelId);
    if (novel) novel.readingProgress = readingProgress;
  });
}

function topParagraph() {
  const paragraphs = [...chapterText.children];
  const index = paragraphs.findIndex((paragraph) => paragraph.getBoundingClientRect().bottom > 40);
  return index === -1 ? paragraphs.length - 1 : index;
}

function savePosition(chapter, { completed = false } = {}) {
  if (peeking()) return;
  if (currentChapter !== chapter && currentChapter?.id !== chapter.id) return;
  if (reader.hidden || chapterText.children.length === 0) return;
  saveProgress(chapter.novelId, { chapterNumber: chapter.chapterNumber, sourceParagraph: topParagraph(), ...(completed ? { completed } : {}) })
    .catch((error) => { readerStatus.textContent = error.message; });
}

const endObserver = new IntersectionObserver(([entry]) => {
  window.clearTimeout(readTimer);
  const chapter = currentChapter;
  if (entry.isIntersecting && chapter) readTimer = window.setTimeout(() => savePosition(chapter, { completed: true }), 1_000);
});

function restorePosition(chapter) {
  const query = new URLSearchParams(window.location.search);
  const saved = novels.find((novel) => novel.id === chapter.novelId)?.readingProgress;
  const target = query.has('p') ? Number(query.get('p')) : saved?.chapterNumber === chapter.chapterNumber ? saved.sourceParagraph : 0;
  if (query.has('p')) setReaderState(chapter.novelId, chapter.chapterNumber, { replace: true, peek: peeking() });
  if (target > 0) chapterText.children[Math.min(target, chapterText.children.length - 1)]?.scrollIntoView({ block: 'start' });
  // A link to the first paragraph must still land on the chapter, below the shelf and workspace.
  else if (query.has('p')) (peeking() ? peekNotice : chapterTitle).scrollIntoView();
}

function bookmarkItem(bookmark) {
  const where = `${bookmark.novelTitle}, ${bookmark.chapterTitle}, paragraph ${bookmark.sourceParagraph + 1}`;
  const jump = element('a', { href: `/?${new URLSearchParams({ novel: bookmark.novelId, chapter: bookmark.chapterNumber, p: bookmark.sourceParagraph })}`, textContent: where });
  const note = element('input', { value: bookmark.note, maxLength: 2000, placeholder: 'Add a note', ariaLabel: `Note for ${where}` });
  const status = element('span', { className: 'bookmark-status', role: 'status' });
  const form = element('form', {}, note, element('button', { type: 'submit', textContent: 'Save note' }));
  const remove = element('button', { type: 'button', textContent: 'Remove' });
  const item = element('li', {}, jump, element('blockquote', { textContent: bookmark.snippet }), form, remove, status);
  const path = `${novelPath(bookmark.novelId)}/bookmarks/${encodeURIComponent(bookmark.id)}`;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await jsonRequest(path, 'PATCH', { note: note.value });
      status.textContent = 'Note saved.';
    } catch (error) { status.textContent = error.message; }
  });
  remove.addEventListener('click', async () => {
    if (!window.confirm('Remove this bookmark and its note?')) return;
    try {
      await request(path, { method: 'DELETE' });
      item.remove();
    } catch (error) { status.textContent = error.message; }
  });
  return item;
}

async function refreshNovelBookmarks(novelId) {
  const { items } = await request(`${novelPath(novelId)}/bookmarks`);
  if (readerState()?.novelId !== novelId) return;
  novelBookmarks.hidden = items.length === 0;
  novelBookmarkList.replaceChildren(...items.map(bookmarkItem));
}

async function addBookmark(sourceParagraph) {
  const chapter = currentChapter;
  if (!chapter) return;
  try {
    await jsonRequest(`${novelPath(chapter.novelId)}/bookmarks`, 'POST', { chapterNumber: chapter.chapterNumber, sourceParagraph });
    await refreshNovelBookmarks(chapter.novelId);
    novelBookmarks.open = true;
    readerStatus.textContent = '';
    translationStatus.textContent = `Paragraph ${sourceParagraph + 1} bookmarked.`;
  } catch (error) { readerStatus.textContent = error.message; }
}

const progressShare = (entry) => entry.chapterCount === 0 ? 0 : entry.readChapterCount / entry.chapterCount;

const shelfOrder = {
  opened: (a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''),
  title: (a, b) => a.title.localeCompare(b.title),
  added: (a, b) => b.addedAt.localeCompare(a.addedAt),
  progress: (a, b) => progressShare(b) - progressShare(a)
};

function openButton(entry, label) {
  const button = element('button', { type: 'button', textContent: label, ariaLabel: `${label} ${entry.title}` });
  button.dataset.novelId = entry.id;
  return button;
}

function shelfCard(entry) {
  const status = element('select', { ariaLabel: `Shelf for ${entry.title}` }, ...Object.entries(shelfNames).map(([value, textContent]) => element('option', { value, textContent })));
  status.value = entry.status;
  status.addEventListener('change', async () => {
    try {
      await jsonRequest(`${novelPath(entry.id)}/library-entry`, 'PATCH', { status: status.value });
      await refreshShelf();
    } catch (error) { homeStatus.textContent = error.message; }
  });
  const opened = entry.lastOpenedAt ? `Last opened ${new Date(entry.lastOpenedAt).toLocaleDateString()}` : 'Not opened yet';
  const cover = entry.coverVersion
    ? element('img', { className: 'cover', alt: '', src: `${novelPath(entry.id)}/cover?v=${encodeURIComponent(entry.coverVersion)}` })
    : element('span', { className: 'cover', ariaHidden: 'true', textContent: Array.from(entry.title)[0] });
  const details = element('button', { type: 'button', textContent: 'Settings', ariaLabel: `Settings for ${entry.title}` });
  details.addEventListener('click', () => { void openSettings(entry.id, entry.currentChapterNumber || 1, { push: true }); });
  const byline = [entry.author, entry.tags.join(', ')].filter(Boolean).join('. ');
  return element('li', { className: 'shelf-card' },
    cover,
    element('div', { className: 'shelf-card-body' },
      element('h3', { textContent: entry.title }),
      ...(byline ? [element('p', { textContent: byline })] : []),
      element('progress', { max: Math.max(entry.chapterCount, 1), value: entry.readChapterCount, ariaLabel: `Chapters read in ${entry.title}` }),
      element('p', { textContent: `${entry.readChapterCount} of ${entry.chapterCount} chapters read. ${opened}.` }),
      element('div', { className: 'shelf-card-actions' }, openButton(entry, 'Open'), details, status)));
}

const epubFile = document.querySelector('#epub-file');
const epubReview = document.querySelector('#epub-review');
const epubSummary = document.querySelector('#epub-summary');
const epubTarget = document.querySelector('#epub-target');
const epubConfirm = document.querySelector('#epub-confirm');
const epubTitle = document.querySelector('#epub-title');
const epubTitleLabel = document.querySelector('#epub-title-label');
const epubStatus = document.querySelector('#epub-status');
let epubToken = 0;

const epubRequest = (path, parameters, file) => request(`${path}?${new URLSearchParams(parameters)}`, { method: 'POST', headers: { 'content-type': 'application/epub+zip' }, body: file });

function resetEpubImport(message = '') {
  epubToken += 1;
  epubFile.value = '';
  epubReview.hidden = true;
  epubStatus.textContent = message;
}

function renderEpubReview(preview) {
  const list = (heading, { count, items }, line) => count === 0 ? [] : [element('details', {},
    element('summary', { textContent: `${heading}: ${count}` }),
    element('ul', {}, ...items.map((item) => element('li', { textContent: line(item) }))))];
  epubSummary.replaceChildren(
    element('p', { textContent: `${preview.title}${preview.author ? ` by ${preview.author}` : ''}. ${preview.chapterCount} chapters, numbered ${preview.firstChapterNumber} to ${preview.lastChapterNumber}.` }),
    element('p', { textContent: preview.alreadyImported ? `This file is already in ${preview.alreadyImported.title}.` : `${preview.newCount} new, ${preview.identicalCount} already there.` }),
    ...list('Kept as they are (not imported)', preview.conflicts, (item) => `${item.title}: ${item.reason}`),
    ...list('Pages without a chapter number (not imported)', preview.skippedPages, (title) => title));
  epubTarget.replaceChildren(element('option', { value: 'new', textContent: 'A new novel' }), ...preview.candidates.map((novel) => element('option', { value: novel.id, textContent: novel.title })));
  epubTarget.value = preview.targetNovelId ?? 'new';
  epubTitleLabel.hidden = epubTarget.value !== 'new';
  epubTitle.value = preview.title;
  epubConfirm.disabled = Boolean(preview.alreadyImported) || (!preview.targetNovelId && preview.newCount === 0);
  epubReview.hidden = false;
}

async function previewEpub(novelId) {
  const file = epubFile.files[0];
  if (!file) return;
  const token = ++epubToken;
  epubConfirm.disabled = true;
  epubStatus.textContent = 'Reading the book...';
  try {
    const preview = await epubRequest('/api/v1/epub-imports/preview', novelId ? { novelId } : {}, file);
    if (token !== epubToken) return;
    renderEpubReview(preview);
    epubStatus.textContent = '';
  } catch (error) {
    if (token === epubToken) resetEpubImport(error.message);
  }
}

epubFile.addEventListener('change', () => { epubReview.hidden = true; void previewEpub(); });
epubTarget.addEventListener('change', () => { void previewEpub(epubTarget.value); });
document.querySelector('#epub-cancel').addEventListener('click', () => resetEpubImport());
epubConfirm.addEventListener('click', async () => {
  const file = epubFile.files[0];
  epubConfirm.disabled = true;
  epubStatus.textContent = 'Importing...';
  try {
    const { importedCount } = await epubRequest('/api/v1/epub-imports', { novelId: epubTarget.value, fileName: file.name, ...(epubTarget.value === 'new' && epubTitle.value.trim() ? { title: epubTitle.value.trim() } : {}) }, file);
    resetEpubImport(`Imported ${importedCount} chapters.`);
    await refreshLibrary();
    await refreshShelf();
  } catch (error) {
    epubStatus.textContent = error.message;
    epubConfirm.disabled = false;
  }
});

const detailsView = document.querySelector('#details-view');
const detailsReview = document.querySelector('#details-review');
const detailsUnmapped = document.querySelector('#details-unmapped');
const detailsRefresh = document.querySelector('#details-refresh');
const detailsStatus = document.querySelector('#details-status');
const detailsEditor = document.querySelector('#details-editor');
const detailsForm = document.querySelector('#details-form');
let detailsEntry = null;
let detailsData = null;

const formValue = (data, name) => name === 'tags' ? data.tags.join(', ') : data.fields[name]?.value ?? '';

function renderDetails(data) {
  detailsData = data;
  const text = (name) => data.fields[name]?.value;
  const facts = [['English title', text('title_en')], ['Original title', text('title_original')], ['Written by', text('author')], ['Publication status', text('status')?.replace(/^[a-z]/, (letter) => letter.toUpperCase())], ['Tags', data.tags.join(', ')]]
    .filter(([, value]) => value)
    .flatMap(([label, value]) => [element('dt', { textContent: label }), element('dd', { textContent: value })]);
  const summary = text('summary_en') ?? text('summary_original');
  const machine = data.fields.summary_en?.source === 'llm-translation';
  detailsView.replaceChildren(
    ...(data.hasCover ? [element('img', { className: 'cover', alt: `Cover of ${detailsEntry.title}`, src: `${novelPath(data.novelId)}/cover?v=${Date.now()}` })] : []),
    ...(facts.length ? [element('dl', {}, ...facts)] : []),
    ...(summary ? summary.split('\n\n').map((paragraph) => element('p', { textContent: paragraph })) : [element('p', { textContent: 'No summary yet.' })]),
    ...(machine ? [element('p', { className: 'details-note', textContent: 'Machine translation of the source summary.' })] : []));
  detailsReview.hidden = data.unmappedTags.length === 0;
  detailsUnmapped.replaceChildren(...data.unmappedTags.map(reviewItem));
  detailsRefresh.hidden = !data.canRefresh;
  for (const field of detailsForm.querySelectorAll('[name]')) field.value = formValue(data, field.name);
}

// Runs one change for the open novel and ignores the answer if another novel was opened meanwhile.
async function changeDetails(message, action) {
  const entry = detailsEntry;
  detailsStatus.textContent = message;
  try {
    const data = await action(`${novelPath(entry.id)}/metadata`);
    if (entry !== detailsEntry) return;
    renderDetails(data);
    detailsStatus.textContent = data.warnings?.join(' ') ?? '';
    await refreshShelf();
  } catch (error) {
    if (entry === detailsEntry) detailsStatus.textContent = error.message;
  }
}

function reviewItem(alias) {
  const input = element('input', { required: true, maxLength: 60, ariaLabel: `English name for ${alias}` });
  const ignore = element('button', { type: 'button', textContent: 'Dismiss', ariaLabel: `Dismiss ${alias}` });
  const resolve = (tag) => changeDetails('Saving...', (path) => jsonRequest(`${path}/unmapped-tags`, 'POST', { alias, tag }));
  const form = element('form', {}, element('span', { textContent: alias }), input, element('button', { type: 'submit', textContent: 'Add tag' }), ignore);
  form.addEventListener('submit', (event) => { event.preventDefault(); void resolve(input.value); });
  ignore.addEventListener('click', () => { void resolve(null); });
  return element('li', {}, form);
}

const learnedNames = document.querySelector('#learned-names');
const learnedNamesList = document.querySelector('#learned-names-list');
const learnedNamesStatus = document.querySelector('#learned-names-status');
const approveConsistent = document.querySelector('#approve-consistent');
let learnedNamesNovelId = null;
// The first few names keep the page short; the rest are one click away.
const LEARNED_NAMES_SHOWN = 10;
const showMoreNames = document.querySelector('#show-more-names');
let learnedNamesExpanded = false;
let learnedNamesData = null;

const plural = (count, word) => `${count.toLocaleString('en-US')} ${count === 1 ? word : `${word}s`}`;

function renderLearnedNames(data) {
  learnedNames.hidden = data.total === 0 && data.queued === 0;
  approveConsistent.hidden = data.consistentCount === 0;
  approveConsistent.textContent = `Approve ${plural(data.consistentCount, 'consistent name')}`;
  learnedNamesData = data;
  const visible = learnedNamesExpanded ? data.items : data.items.slice(0, LEARNED_NAMES_SHOWN);
  learnedNamesList.replaceChildren(...visible.map(learnedNameItem));
  showMoreNames.hidden = visible.length === data.items.length;
  showMoreNames.textContent = `Show ${plural(data.items.length - visible.length, 'more name')}`;
  if (data.total > data.items.length) learnedNamesStatus.textContent = `Showing ${data.items.length} of ${plural(data.total, 'name')}, the most frequent first.`;
  else learnedNamesStatus.textContent = data.total === 0 ? `Reading ${plural(data.queued, 'new chapter')} for names.` : '';
}

// Runs one change for the open novel and ignores the answer if another novel was opened meanwhile.
async function changeLearnedNames(message, action) {
  const novelId = learnedNamesNovelId;
  learnedNamesStatus.textContent = message;
  try {
    const data = await action(`${novelPath(novelId)}/learned-names`);
    if (novelId !== learnedNamesNovelId) return;
    renderLearnedNames(data);
    if (data.approved !== undefined) learnedNamesStatus.textContent = `Approved ${plural(data.approved, 'name')}.`;
  } catch (error) {
    if (novelId === learnedNamesNovelId) learnedNamesStatus.textContent = error.message;
  }
}

const translationSettingsSection = document.querySelector('#translation-settings');
const translationSettingsForm = document.querySelector('#translation-settings-form');
const novelModel = document.querySelector('#novel-model');
const translationSettingsStatus = document.querySelector('#translation-settings-status');
let translationSettingsNovelId = null;

// The range picker follows the novel's model, or the server default when the novel has none.
function syncRangeModel(defaultModel) {
  const preferred = novelModel.dataset.saved || defaultModel || translationModel.dataset.defaultModel;
  if ([...translationModel.options].some((option) => option.value === preferred)) translationModel.value = preferred;
}

async function loadTranslationSettings(novelId, show) {
  translationSettingsNovelId = novelId;
  novelModel.dataset.saved = '';
  syncRangeModel();
  translationSettingsSection.hidden = !show;
  translationSettingsStatus.textContent = '';
  if (!show) return;
  novelModel.disabled = true;
  try {
    const [settings, models] = await Promise.all([
      request(`${novelPath(novelId)}/translation-settings`),
      request('/api/v1/translation-models').catch(() => ({ items: [], defaultModel: null }))
    ]);
    if (translationSettingsNovelId !== novelId) return;
    const choices = [...models.items];
    if (settings.model && !choices.includes(settings.model)) choices.push(settings.model);
    novelModel.replaceChildren(
      new Option(models.defaultModel ? `Default (${models.defaultModel})` : 'Default', ''),
      ...choices.map((model) => new Option(models.items.includes(model) ? model : `${model} (not installed)`, model))
    );
    novelModel.value = settings.model ?? '';
    novelModel.dataset.saved = settings.model ?? '';
    syncRangeModel(models.defaultModel);
    novelModel.disabled = false;
    translationSettingsForm.elements.styleNotes.value = settings.styleNotes;
  } catch (error) {
    if (translationSettingsNovelId === novelId) translationSettingsStatus.textContent = error.message;
  }
}

translationSettingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const novelId = translationSettingsNovelId;
  const button = translationSettingsForm.querySelector('button[type="submit"]');
  button.disabled = true;
  translationSettingsStatus.textContent = 'Saving.';
  try {
    const saved = await jsonRequest(`${novelPath(novelId)}/translation-settings`, 'PATCH', {
      model: novelModel.value || null,
      styleNotes: translationSettingsForm.elements.styleNotes.value
    });
    if (translationSettingsNovelId !== novelId) return;
    novelModel.dataset.saved = saved.model ?? '';
    syncRangeModel();
    translationSettingsForm.elements.styleNotes.value = saved.styleNotes;
    translationSettingsStatus.textContent = 'Saved. Chapters translated from now on use these settings.';
  } catch (error) {
    if (translationSettingsNovelId === novelId) translationSettingsStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const LEARNED_RENDERINGS_SHOWN = 5;
function learnedNameItem(item) {
  const used = item.usedRenderings.filter(({ text }) => text !== item.suggested).map(({ text, count }) => `${text} (${count})`);
  // The most used spellings tell the story; a name met in hundreds of chapters can have dozens.
  const shown = used.length > LEARNED_RENDERINGS_SHOWN ? [...used.slice(0, LEARNED_RENDERINGS_SHOWN), `and ${used.length - LEARNED_RENDERINGS_SHOWN} more`] : used;
  const facts = [item.type, item.gender, `seen in ${plural(item.chapterCount, 'chapter')}`, ...(shown.length ? [`translated as ${shown.join(', ')}`] : [])].filter(Boolean).join(' · ');
  const input = element('input', { required: true, maxLength: 60, value: item.suggested, ariaLabel: `English for ${item.sourceTerm}` });
  const reject = element('button', { type: 'button', textContent: 'Reject', ariaLabel: `Reject ${item.sourceTerm}` });
  // The buttons wrap together, so on a narrow screen they sit side by side under the input.
  const actions = element('span', { className: 'learned-name-actions' }, element('button', { type: 'submit', textContent: 'Approve', ariaLabel: `Approve ${item.sourceTerm}` }), reject);
  const form = element('form', {}, input, actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void changeLearnedNames('Saving...', (path) => jsonRequest(`${path}/approve`, 'POST', { sourceTerm: item.sourceTerm, rendering: input.value }));
  });
  reject.addEventListener('click', () => { void changeLearnedNames('Saving...', (path) => jsonRequest(`${path}/reject`, 'POST', { sourceTerm: item.sourceTerm })); });
  return element('li', {}, element('span', { className: 'learned-name-term', lang: 'zh', textContent: item.sourceTerm }), element('p', { className: 'learned-name-facts', textContent: facts }), form);
}

approveConsistent.addEventListener('click', () => {
  if (!window.confirm(`${approveConsistent.textContent} with their suggested English? Approved names are added to this novel's memory and cannot be rejected here afterwards.`)) return;
  void changeLearnedNames('Approving...', (path) => request(`${path}/approve-consistent`, { method: 'POST' }));
});

showMoreNames.addEventListener('click', () => {
  learnedNamesExpanded = true;
  renderLearnedNames(learnedNamesData);
  // The button is gone now, so focus moves to the first name it revealed.
  learnedNamesList.children[LEARNED_NAMES_SHOWN]?.querySelector('input')?.focus();
});

function loadLearnedNames(novelId) {
  learnedNamesNovelId = novelId;
  learnedNamesExpanded = false;
  learnedNames.hidden = true;
  learnedNamesList.replaceChildren();
  return changeLearnedNames('', (path) => request(path));
}

async function loadDetails(entry) {
  detailsEntry = entry;
  detailsView.replaceChildren();
  detailsReview.hidden = true;
  detailsRefresh.hidden = true;
  detailsRefresh.disabled = false;
  detailsEditor.open = false;
  detailsStatus.textContent = 'Loading...';
  await changeDetails('Loading...', (path) => request(path));
}

detailsRefresh.addEventListener('click', async () => {
  detailsRefresh.disabled = true;
  await changeDetails('Fetching details. Translating the summary can take a few minutes.', (path) => request(`${path}/refresh`, { method: 'POST' }));
  detailsRefresh.disabled = false;
});
detailsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  // Only changed fields are sent, so saving does not lock everything that was merely displayed.
  const changed = [...detailsForm.querySelectorAll('[name]')].filter((field) => field.value !== formValue(detailsData, field.name));
  const fields = Object.fromEntries(changed.filter((field) => field.name !== 'tags').map((field) => [field.name, field.value]));
  const tagField = changed.find((field) => field.name === 'tags');
  const tags = tagField?.value.split(',').map((tag) => tag.trim()).filter(Boolean);
  void changeDetails('Saving...', (path) => jsonRequest(path, 'PATCH', { fields, ...(tags ? { tags } : {}) }));
});

function renderShelves() {
  const visible = shelfItems
    .filter((entry) => (!filterStatus.value || entry.status === filterStatus.value)
      && (!filterTag.value || entry.tags.includes(filterTag.value))
      && (!filterLanguage.value || entry.sourceLanguage === filterLanguage.value))
    .sort(shelfOrder[librarySort.value]);
  shelves.replaceChildren(...Object.entries(shelfNames).flatMap(([status, name]) => {
    const entries = visible.filter((entry) => entry.status === status);
    return entries.length === 0 ? [] : [element('section', {}, element('h2', { textContent: name }), element('ul', { className: 'shelf' }, ...entries.map(shelfCard)))];
  }));
  homeStatus.textContent = visible.length > 0 ? '' : librarySearch.value.trim() || shelfItems.length > 0 ? 'No novels match.' : 'Your shelf is empty.';
}

function fillFilter(select, values, label = (value) => value) {
  const selected = select.value;
  select.replaceChildren(element('option', { value: '', textContent: 'All' }), ...values.map((value) => element('option', { value, textContent: label(value) })));
  select.value = values.includes(selected) ? selected : '';
}

function renderContinueReading() {
  const entry = shelfItems.filter((item) => item.currentChapterNumber).sort((a, b) => b.progressUpdatedAt.localeCompare(a.progressUpdatedAt))[0];
  continueReading.hidden = !entry;
  continueReading.replaceChildren(...entry ? [
    element('p', { className: 'eyebrow', textContent: 'Continue reading' }),
    element('h2', { textContent: entry.title }),
    element('p', { textContent: entry.currentChapterTitle }),
    element('p', { className: 'continue-time', textContent: `Opened ${new Date(entry.progressUpdatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` }),
    openButton(entry, 'Resume')
  ] : []);
}

async function refreshShelf() {
  const token = ++homeToken;
  const query = librarySearch.value.trim();
  const { items } = await request(`/api/v1/library${query ? `?${new URLSearchParams({ q: query })}` : ''}`);
  if (token !== homeToken) return;
  shelfItems = items;
  if (!query) {
    fillFilter(filterTag, [...new Set(items.flatMap((entry) => entry.tags))].sort());
    fillFilter(filterLanguage, [...new Set(items.map((entry) => entry.sourceLanguage))].sort());
    renderContinueReading();
  }
  renderShelves();
}

const backupButton = document.querySelector('#backup-create');
const backupStatus = document.querySelector('#backup-status');
backupButton.addEventListener('click', async () => {
  backupButton.disabled = true;
  backupStatus.textContent = 'Backing up...';
  try {
    const backup = await request('/api/v1/backups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    backupStatus.textContent = `Saved ${Math.round(backup.totalBytes / 1_000_000)} MB to ${backup.backupDirectory}`;
  } catch (error) {
    backupStatus.textContent = error.message;
  } finally {
    backupButton.disabled = false;
  }
});

async function showHome() {
  restoreFind();
  stopTracking();
  endObserver.disconnect();
  currentChapter = null;
  hideWorkspace();
  showView('home');
  renderLibrary();
  if (filterStatus.options.length === 1) fillFilter(filterStatus, Object.keys(shelfNames), (value) => shelfNames[value]);
  try {
    await progressQueue;
    const [{ items }] = await Promise.all([request('/api/v1/bookmarks'), refreshShelf()]);
    allBookmarkList.replaceChildren(...items.length ? items.map(bookmarkItem) : [element('li', { textContent: 'No bookmarks yet.' })]);
  } catch (error) { homeStatus.textContent = error.message; }
}

const peekNotice = document.querySelector('#peek-notice');
const findForm = document.querySelector('#find-form');
const findQuery = document.querySelector('#find-query');
const findNovel = document.querySelector('#find-novel');
const findStatus = document.querySelector('#find-status');
const findResults = document.querySelector('#find-results');
const findMore = document.querySelector('#find-more');
let findToken = 0;

function findItem(result) {
  const href = `/?${new URLSearchParams({ novel: result.novelId, chapter: result.chapterNumber, p: result.paragraph, peek: '1' })}`;
  return element('li', {},
    element('a', { href, textContent: `${result.novelTitle}, ${result.chapterTitle}` }),
    element('blockquote', {}, ...result.snippet.map((part) => part.match ? element('mark', { textContent: part.text }) : part.text)));
}

async function runFind({ more = false } = {}) {
  const query = findQuery.value.trim();
  const token = ++findToken;
  const offset = more ? findResults.children.length : 0;
  if (!more) findResults.replaceChildren();
  findMore.hidden = true;
  if (!query) { findStatus.textContent = ''; return; }
  findStatus.textContent = 'Searching...';
  try {
    const { items, total, pending } = await request(`/api/v1/search?${new URLSearchParams({ q: query, offset, ...(findNovel.value ? { novelId: findNovel.value } : {}) })}`);
    if (token !== findToken) return;
    findResults.append(...items.map(findItem));
    const found = total === 0 ? 'No chapters match.' : `${total} ${total === 1 ? 'chapter matches' : 'chapters match'}.`;
    findStatus.textContent = pending > 0 ? `${found} Still indexing, so some chapters may be missing.` : found;
    findMore.hidden = findResults.children.length >= total;
  } catch (error) {
    if (token === findToken) findStatus.textContent = error.message;
  }
}

// The search lives in the address, so going back from a result shows it again.
function restoreFind() {
  const query = new URLSearchParams(window.location.search);
  findNovel.replaceChildren(element('option', { value: '', textContent: 'All novels' }), ...novels.map((novel) => element('option', { value: novel.id, textContent: novel.title })));
  findQuery.value = query.get('find') ?? '';
  findNovel.value = query.get('in') ?? '';
  // Coming back to a search returns to its results, not the top of the page.
  void runFind().then(() => { if (query.has('find')) findForm.scrollIntoView(); });
}

findForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = findQuery.value.trim();
  window.history.replaceState({}, '', query ? `/?${new URLSearchParams({ find: query, ...(findNovel.value ? { in: findNovel.value } : {}) })}` : '/');
  void runFind();
});
findMore.addEventListener('click', () => { void runFind({ more: true }); });
document.querySelector('#peek-keep').addEventListener('click', () => {
  if (!currentChapter) return;
  setReaderState(currentChapter.novelId, currentChapter.chapterNumber, { replace: true });
  peekNotice.hidden = true;
  savePosition(currentChapter);
});

// Opening a chapter translates it, then the next two, on the server; this polls until the open chapter has English.
let readingToken = 0;
let readingTimer = null;

function stopReading() {
  readingToken += 1;
  if (readingTimer !== null) clearTimeout(readingTimer);
  readingTimer = null;
  translating.hidden = true;
}

function showTranslating(message, { retry = false } = {}) {
  translatingStatus.textContent = message;
  translatingRetry.hidden = !retry;
  translating.hidden = false;
}

async function startReading(chapter, hasTranslation) {
  stopReading();
  if (!chapter.needsTranslation) return;
  const token = readingToken;
  const path = `/api/v1/novels/${encodeURIComponent(chapter.novelId)}/chapters/${chapter.chapterNumber}`;
  const current = () => token === readingToken && currentChapter?.id === chapter.id && !reader.hidden;
  if (!hasTranslation) showTranslating('Translating this chapter. The Chinese text shows until the English is ready.');
  try {
    await request(`${path}/reading`, { method: 'POST' });
  } catch (error) {
    if (current() && !hasTranslation) showTranslating(`Translation could not start: ${error.message}.`, { retry: true });
    return;
  }
  if (hasTranslation) return;
  const poll = async () => {
    readingTimer = null;
    if (!current()) return;
    try {
      const status = await request(`/api/v1/novels/${encodeURIComponent(chapter.novelId)}/reading`);
      if (!current()) return;
      const mine = status.chapterNumber === chapter.chapterNumber;
      if (mine && status.error?.chapterNumber === chapter.chapterNumber) {
        showTranslating(`Translation stopped: ${status.error.message}.`, { retry: status.error.retryable });
        return;
      }
      if (mine && status.retrying?.chapterNumber === chapter.chapterNumber) {
        showTranslating(`Translating this chapter. ${sentence(status.retrying.message)}; trying again (attempt ${status.retrying.attempt + 1} of 3).`);
      }
      if (!mine || !status.pending.includes(chapter.chapterNumber)) {
        const fresh = await request(path);
        if (!current()) return;
        if (fresh.translationRevisionId) {
          // English paragraphs line up with the Chinese ones, so the reader stays on the paragraph they were reading.
          const paragraph = topParagraph();
          renderChapter(fresh);
          if (paragraph > 0) chapterText.children[Math.min(paragraph, chapterText.children.length - 1)]?.scrollIntoView({ block: 'start' });
          return;
        }
        // Another chapter of this novel took over its window, for example in a second tab: ask again for this one.
        if (!mine) await request(`${path}/reading`, { method: 'POST' });
      }
    } catch (error) {
      if (current()) showTranslating(`Checking the translation failed: ${error.message}. Retrying.`);
    }
    if (current()) readingTimer = setTimeout(poll, 1500);
  };
  readingTimer = setTimeout(poll, 1000);
}

translatingRetry.addEventListener('click', () => {
  if (currentChapter) void startReading(currentChapter, false);
});

function showSettingsPrompt(message) {
  settingsPrompt.textContent = message;
  settingsPrompt.hidden = false;
}

function showReaderMessage(title, message) {
  stopReading();
  stopTracking();
  endObserver.disconnect();
  showView('reader');
  novelBookmarks.hidden = true;
  peekNotice.hidden = true;
  currentChapter = null;
  chapterNumber.textContent = '';
  chapterTitle.textContent = title;
  chapterText.replaceChildren(Object.assign(document.createElement('p'), { textContent: message }));
  showWarnings([]);
  void loadContext(null);
  chapterInfo.hidden = true;
  translationStatus.textContent = '';
  resetFeedbackForm();
  clearFeedbackStatus();
  reportTranslation.hidden = true;
  hideWorkspace();
  const state = readerState();
  if (state) showSettingsPrompt('Add chapters in Novel settings to start reading.');
  setNavigationAvailability(null);
}

function setFeedbackStatus(message, { error = false } = {}) {
  feedbackStatus.setAttribute('role', error ? 'alert' : 'status');
  feedbackStatus.textContent = message;
  if (error) feedbackStatus.focus();
}

function clearFeedbackStatus() {
  feedbackStatus.setAttribute('role', 'status');
  feedbackStatus.textContent = '';
}

// Paragraph numbers are 1-based positions in the chapter, as the server numbers them.
const FEEDBACK_PICK_LIMIT = 20;
const feedbackPicks = new Set();
let picking = false;

function updatePicks() {
  const picks = [...feedbackPicks].sort((left, right) => left - right);
  const attached = picks.length > 0 ? `${picks.length} paragraph${picks.length === 1 ? '' : 's'} attached (${picks.join(', ')}).` : '';
  chapterText.classList.toggle('picking', picking);
  feedbackPick.setAttribute('aria-pressed', String(picking));
  feedbackPick.textContent = picking ? 'Done picking' : 'Pick paragraphs';
  feedbackClearPicks.hidden = picks.length === 0;
  feedbackPicked.textContent = attached || 'Optional: attach the paragraphs your feedback is about, so the check sees the exact text.';
  pickBar.hidden = !picking;
  pickBarStatus.textContent = attached || 'Tap the paragraphs your feedback is about.';
  [...chapterText.children].forEach((paragraph, at) => {
    const picked = feedbackPicks.has(at + 1);
    paragraph.classList.toggle('picked', picked);
    if (picking) {
      paragraph.tabIndex = 0;
      paragraph.setAttribute('role', 'button');
      paragraph.setAttribute('aria-pressed', String(picked));
    } else {
      for (const name of ['tabindex', 'role', 'aria-pressed']) paragraph.removeAttribute(name);
    }
  });
}

function togglePick(paragraph) {
  const position = [...chapterText.children].indexOf(paragraph) + 1;
  if (position < 1) return;
  if (feedbackPicks.has(position)) feedbackPicks.delete(position);
  else if (feedbackPicks.size >= FEEDBACK_PICK_LIMIT) {
    pickBarStatus.textContent = `You can attach up to ${FEEDBACK_PICK_LIMIT} paragraphs.`;
    return;
  } else feedbackPicks.add(position);
  updatePicks();
}

function stopPicking() {
  picking = false;
  updatePicks();
  feedbackText.focus();
}

function resetFeedbackForm() {
  feedbackForm.reset();
  feedbackForm.hidden = true;
  feedbackSubmit.disabled = false;
  reportTranslation.hidden = !(currentChapter?.translatedText && currentChapter.translationRevisionId);
  reportTranslation.setAttribute('aria-expanded', 'false');
  feedbackText.removeAttribute('aria-invalid');
  feedbackPicks.clear();
  picking = false;
  updatePicks();
}

function showFeedbackForm() {
  if (!currentChapter?.translatedText || !currentChapter.translationRevisionId) return;
  feedbackForm.hidden = false;
  reportTranslation.hidden = true;
  reportTranslation.setAttribute('aria-expanded', 'true');
  clearFeedbackStatus();
  feedbackText.focus();
}

function feedbackOutcome(result) {
  const ignored = result.ignoredCorrections > 0
    ? ` ${result.ignoredCorrections} suggested change${result.ignoredCorrections === 1 ? '' : 's'} did not match the chapter text and ${result.ignoredCorrections === 1 ? 'was' : 'were'} ignored.`
    : '';
  if (!result.accepted) return `Not applied: ${result.summary}${ignored}`;
  const saved = result.saved > 0 ? `Saved ${result.saved} change${result.saved === 1 ? '' : 's'} to memory.` : 'Nothing new was saved to memory.';
  return `Accepted: ${result.summary} ${saved}${ignored}`;
}

const chapterInfo = document.querySelector('#chapter-info');
function showChapterInfo(chapter, hasTranslation) {
  const parts = [];
  if (hasTranslation && chapter.model) parts.push(`Translated with ${chapter.model}. `);
  if (/^https?:\/\//.test(chapter.sourceUrl ?? '')) parts.push(element('a', { href: chapter.sourceUrl, rel: 'noreferrer', target: '_blank', textContent: 'Chinese source' }));
  chapterInfo.replaceChildren(...parts);
  chapterInfo.hidden = parts.length === 0;
}

const CONTEXT_KEY = 'inktrail.context';
const CONTEXT_POLL_MS = 1500;
const contextEnabled = document.querySelector('#context-enabled');
const contextStatus = document.querySelector('#context-status');
const contextDetails = document.querySelector('#context-details');
const contextRetry = document.querySelector('#context-retry');
let contextChapter = null;
let contextTicket = 0;
contextEnabled.checked = localStorage.getItem(CONTEXT_KEY) === 'on';

function showContextStatus(message, { retry = false } = {}) {
  contextStatus.textContent = message;
  contextDetails.hidden = true;
  contextRetry.hidden = !retry;
}

function showContext(chapter, { context, priorChapterNumber }) {
  const characters = context.characters.map((character) => element('li', {},
    element('strong', {}, character.name),
    ` - Cultivation: ${character.cultivationLevel || 'unknown'}; sect: ${character.sectAffiliation || 'unknown'}; relation: ${character.relationshipToProtagonist || 'unknown'}`));
  document.querySelector('#context-characters').replaceChildren(...(characters.length ? characters : [element('li', {}, 'No named characters in this chapter.')]));
  document.querySelector('#context-location').textContent = context.location || 'Not stated in this chapter.';
  if (priorChapterNumber === null) showContextStatus('Started fresh at this chapter.');
  else if (priorChapterNumber === chapter.chapterNumber - 1) showContextStatus('');
  else showContextStatus(`Carried on from chapter ${priorChapterNumber}, the nearest earlier chapter with context, so some facts may be out of date.`);
  contextDetails.hidden = false;
}

// Legacy behaviour: with context on, every chapter opened in English gets its context built, one model call each.
async function loadContext(chapter) {
  contextChapter = chapter;
  const ticket = ++contextTicket;
  if (!chapter || !contextEnabled.checked) return showContextStatus('');
  if (!chapter.translatedText || !chapter.translationRevisionId) return showContextStatus('Context is built once this chapter is in English.');
  const path = `/api/v1/novels/${encodeURIComponent(chapter.novelId)}/chapters/${chapter.chapterNumber}/context`;
  try {
    let result = await request(path, { method: 'POST' });
    while (result.status === 'building' || result.status === 'waiting') {
      if (ticket !== contextTicket) return;
      showContextStatus(result.status === 'waiting'
        ? 'Waiting for translations to finish before building context.'
        : 'Building context for this chapter. This takes a minute or two.');
      await new Promise((resolve) => window.setTimeout(resolve, CONTEXT_POLL_MS));
      if (ticket !== contextTicket) return;
      result = await request(path);
    }
    if (ticket !== contextTicket) return;
    if (result.status === 'ready') showContext(chapter, result);
    else showContextStatus(`Context could not be built: ${result.error ?? 'unknown error'}`, { retry: true });
  } catch (error) {
    if (ticket === contextTicket) showContextStatus(`Context could not be built: ${error.message}`, { retry: true });
  }
}

contextEnabled.addEventListener('change', () => {
  localStorage.setItem(CONTEXT_KEY, contextEnabled.checked ? 'on' : 'off');
  void loadContext(contextChapter);
});
contextRetry.addEventListener('click', () => void loadContext(contextChapter));

const chapterWarnings = document.querySelector('#chapter-warnings');
function showWarnings(warnings) {
  chapterWarnings.hidden = warnings.length === 0;
  chapterWarnings.open = false;
  chapterWarnings.querySelector('summary').textContent = `${warnings.length} ${warnings.length === 1 ? 'check needs' : 'checks need'} review`;
  const shown = warnings.slice(0, 5).map((warning) => element('li', {}, warning));
  if (warnings.length > 5) shown.push(element('li', { className: 'warnings-more' }, `and ${warnings.length - 5} more`));
  chapterWarnings.querySelector('ul').replaceChildren(...shown);
}

function renderChapter(chapter, { focus = false } = {}) {
  stopTracking();
  endObserver.disconnect();
  showView('reader');
  currentChapter = chapter;
  readerStatus.textContent = '';
  resetFeedbackForm();
  clearFeedbackStatus();
  chapterNumber.textContent = `Chapter ${chapter.chapterNumber}`;
  // Imported books already name the number in their headings.
  chapterNumber.hidden = !chapter.needsTranslation && new RegExp(`\\bchapter\\s*${chapter.chapterNumber}\\b`, 'i').test(chapter.title);
  peekNotice.hidden = !peeking();
  const hasTranslation = Boolean(chapter.translatedText && chapter.translationRevisionId);
  chapterTitle.textContent = hasTranslation && chapter.translatedTitle ? chapter.translatedTitle : chapter.title;
  const titled = /^chapter\s*(\d+)/i.exec(chapterTitle.textContent)?.[1];
  if (titled && Number(titled) !== chapter.chapterNumber) chapterNumber.textContent = `Source position ${chapter.chapterNumber}`;
  chapterText.replaceChildren(...chapter.paragraphs.map((paragraph, index) => {
    const bookmark = element('button', { type: 'button', className: 'bookmark-paragraph', ariaLabel: `Bookmark paragraph ${index + 1}`, title: 'Bookmark this paragraph' });
    bookmark.dataset.paragraph = index;
    const source = chapter.sourceParagraphs?.[index];
    if (!source) return element('p', {}, paragraph, bookmark);
    return element('p', {}, Object.assign(element('span', { className: 'source-text' }, source), { lang: chapter.sourceLanguage }), paragraph, bookmark);
  }));
  chapterText.lang = hasTranslation ? 'en' : chapter.sourceLanguage;
  translationStatus.textContent = '';
  reportTranslation.hidden = !hasTranslation;
  showWarnings(hasTranslation ? chapter.warnings ?? [] : []);
  showChapterInfo(chapter, hasTranslation);
  void loadContext(chapter);
  setNavigationAvailability(chapter);
  hideWorkspace();
  startReading(chapter, hasTranslation);
  if (focus) {
    chapterTitle.focus({ preventScroll: true });
    // On narrow screens the shelf stacks above the reader, so the page top is not the chapter.
    if (reader.offsetTop >= library.offsetTop + library.offsetHeight) (chapterNumber.hidden ? chapterTitle : chapterNumber).scrollIntoView();
    else window.scrollTo(0, 0);
  }
  restorePosition(chapter);
  endObserver.observe(chapterEnd);
  void refreshNovelBookmarks(chapter.novelId).catch((error) => { readerStatus.textContent = error.message; });
}

function renderLibrary() {
  const selectedNovelId = readerState()?.novelId;
  novelList.replaceChildren(...novels.map((novel) => {
    const item = document.createElement('li');
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: novel.title });
    button.dataset.novelId = novel.id;
    if (novel.id === selectedNovelId) button.setAttribute('aria-current', 'page');
    item.append(button);
    return item;
  }));
  libraryStatus.textContent = novels.length === 0 ? 'Your shelf is empty.' : '';
}

async function refreshLibrary() { novels = (await request('/api/v1/novels')).items; renderLibrary(); }
async function showChapter(novelId, number, options) { renderChapter(await request(`/api/v1/novels/${encodeURIComponent(novelId)}/chapters/${number}`), options); }

async function openNovel(novelId) {
  const novel = novels.find((item) => item.id === novelId);
  const number = novel?.readingProgress?.chapterNumber || novel?.firstChapterNumber || 1;
  setReaderState(novelId, number);
  renderLibrary();
  try {
    await showChapter(novelId, number, { focus: true });
  } catch (error) {
    showReaderMessage('No chapters yet', 'This novel has no readable chapter yet.');
    if (error.message !== 'chapter not found') readerStatus.textContent = error.message;
  }
}

async function navigate(direction) {
  const number = direction === 'previous' ? currentChapter?.previousChapterNumber : currentChapter?.nextChapterNumber;
  if (!number || !currentChapter) return;
  await goToChapter(number);
}

async function goToChapter(number) {
  try {
    const novelId = currentChapter.novelId;
    const chapter = await request(`/api/v1/novels/${encodeURIComponent(novelId)}/chapters/${number}`);
    stopTracking();
    const peek = peeking();
    if (!peek) await saveProgress(novelId, { chapterNumber: number });
    setReaderState(novelId, number, { peek });
    renderChapter(chapter, { focus: true });
    await refreshLibrary();
  } catch (error) { readerStatus.textContent = error.message; }
}

// Suggestions come from the server as the reader types, so a novel of thousands of chapters never fills the list.
const jumpList = document.querySelector('#chapter-jump-list');
const jumpChoices = new Map();
let jumpTimer = 0;
let jumpAsked = 0;
async function findChapters(text) {
  const asked = ++jumpAsked;
  const { items } = await request(`/api/v1/novels/${encodeURIComponent(currentChapter.novelId)}/chapters?q=${encodeURIComponent(text)}&limit=20`);
  if (asked !== jumpAsked) return null;
  jumpChoices.clear();
  jumpList.replaceChildren(...items.map((item) => {
    const label = jumpChoices.has(item.title) ? `${item.title} (position ${item.chapterNumber})` : item.title;
    jumpChoices.set(label, item.chapterNumber);
    return element('option', { value: label });
  }));
  return items;
}
async function jumpTo(input, { exactOnly }) {
  const text = input.value.trim();
  if (!text || !currentChapter) return;
  let number = jumpChoices.get(text);
  if (!number && !exactOnly) number = (await findChapters(text))?.[0]?.chapterNumber;
  if (!number) {
    if (!exactOnly) readerStatus.textContent = `No chapter matches "${text}".`;
    return;
  }
  input.value = '';
  input.blur();
  await goToChapter(number);
}
for (const input of document.querySelectorAll('.chapter-jump')) {
  input.addEventListener('input', (event) => {
    clearTimeout(jumpTimer);
    readerStatus.textContent = '';
    // Only a pick from the list goes straight there: typed "Chapter 1" may be the start of "Chapter 12". Enter goes too.
    const picked = !event.inputType || event.inputType === 'insertReplacementText';
    if (picked && jumpChoices.has(input.value.trim())) { void jumpTo(input, { exactOnly: true }); return; }
    if (input.value.trim()) jumpTimer = setTimeout(() => { void findChapters(input.value.trim()).catch(() => {}); }, 200);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(jumpTimer);
    void jumpTo(input, { exactOnly: false }).catch((error) => { readerStatus.textContent = error.message; });
  });
}

novelForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = novelTitle.value.trim();
  if (!title) return;
  try {
    const novel = await request('/api/v1/novels', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
    novelForm.reset();
    await refreshLibrary();
    await openNovel(novel.id);
  } catch (error) { libraryStatus.textContent = error.message; }
});

const sentence = (message) => message.charAt(0).toUpperCase() + message.slice(1);

// One box takes any chapter or book link, as the legacy reader did: the server finds or adds the novel and the chapter.
function linkForm(form, novelId = () => null) {
  const [url, source] = form.querySelectorAll('input');
  const sourceRow = form.querySelector('.link-source');
  const status = form.querySelector('.link-status');
  const button = form.querySelector('button');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!url.value.trim()) { url.focus(); return; }
    const pairing = !sourceRow.hidden && source.value.trim();
    button.disabled = true;
    status.textContent = 'Opening. A new book takes a moment while its chapter list loads.';
    try {
      const opened = await jsonRequest('/api/v1/links', 'POST', { url: url.value.trim(), ...(pairing ? { sourceUrl: source.value.trim() } : {}), ...(novelId() ? { novelId: novelId() } : {}) });
      if (opened.needsSource) {
        sourceRow.hidden = false;
        status.textContent = `${opened.suggestedTitle} is not on your shelf yet. Paste the Chinese link for this same chapter once, and its other chapters will open directly.`;
        source.focus();
        return;
      }
      form.reset();
      sourceRow.hidden = true;
      status.textContent = opened.importing > 0 ? `Importing ${opened.importing} more chapters in the background.` : '';
      await refreshLibrary();
      setReaderState(opened.novelId, opened.chapterNumber);
      renderLibrary();
      await showChapter(opened.novelId, opened.chapterNumber, { focus: true });
    } catch (error) {
      status.textContent = sentence(error.message);
    } finally {
      button.disabled = false;
    }
  });
}
linkForm(document.querySelector('#link-form'));
linkForm(document.querySelector('#novel-link-form'), () => readerState()?.novelId);

checkUpdates.addEventListener('click', async () => {
  const novelId = readerState()?.novelId;
  if (!novelId) return;
  const token = workspaceToken;
  checkUpdates.disabled = true;
  sourceUpdateStatus.textContent = 'Checking the source for new chapters.';
  try {
    const { newChapters, importing, chapterCount } = await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-updates`, { method: 'POST' });
    if (!workspaceStillSelected(novelId, token)) return;
    const found = newChapters > 0 ? `Found ${newChapters} new ${newChapters === 1 ? 'chapter' : 'chapters'}.` : `No new chapters. The source lists ${chapterCount}.`;
    sourceUpdateStatus.textContent = importing > 0 ? `${found} Importing ${importing} in the background.` : found;
    await refreshWorkspace(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) sourceUpdateStatus.textContent = sentence(error.message);
  } finally {
    checkUpdates.disabled = false;
  }
});

library.addEventListener('click', (event) => { const button = event.target.closest('[data-novel-id]'); if (button) openNovel(button.dataset.novelId); });
reader.addEventListener('click', (event) => {
  const button = event.target.closest('[data-direction]');
  if (button) navigate(button.dataset.direction);
  const bookmark = event.target.closest('[data-paragraph]');
  if (bookmark) void addBookmark(Number(bookmark.dataset.paragraph));
  if (event.target.closest('#report-translation')) showFeedbackForm();
  if (event.target.closest('[data-feedback-cancel]')) {
    resetFeedbackForm();
    clearFeedbackStatus();
    reportTranslation.focus();
  }
});
feedbackForm.addEventListener('input', (event) => event.target.removeAttribute('aria-invalid'));
feedbackPick.addEventListener('click', () => { if (picking) stopPicking(); else { picking = true; updatePicks(); } });
feedbackClearPicks.addEventListener('click', () => { feedbackPicks.clear(); updatePicks(); });
document.querySelector('#pick-done').addEventListener('click', stopPicking);
chapterText.addEventListener('click', (event) => {
  const paragraph = picking && event.target.closest('#chapter-text > p');
  if (paragraph) togglePick(paragraph);
});
chapterText.addEventListener('keydown', (event) => {
  const paragraph = picking && (event.key === 'Enter' || event.key === ' ') && event.target.closest('#chapter-text > p');
  if (!paragraph) return;
  event.preventDefault();
  togglePick(paragraph);
});
feedbackForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentChapter?.translatedText || !currentChapter.translationRevisionId) return;
  const feedback = feedbackText.value.trim();
  if (!feedback) {
    feedbackText.setAttribute('aria-invalid', 'true');
    setFeedbackStatus('Write the correction you want checked.', { error: true });
    feedbackText.focus();
    return;
  }
  const checked = currentChapter;
  picking = false;
  updatePicks();
  feedbackSubmit.disabled = true;
  setFeedbackStatus('Checking against the Chinese source. This can take a few minutes.');
  try {
    const path = `/api/v1/novels/${encodeURIComponent(checked.novelId)}/chapters/${checked.chapterNumber}`;
    const result = await jsonRequest(`${path}/feedback-checks`, 'POST', { feedback, paragraphs: [...feedbackPicks] });
    // The reader may have moved to another chapter while the model was checking.
    if (currentChapter !== checked) return;
    if (result.accepted) renderChapter(await request(path));
    else feedbackSubmit.disabled = false;
    setFeedbackStatus(feedbackOutcome(result));
  } catch (error) {
    if (currentChapter !== checked) return;
    feedbackSubmit.disabled = false;
    setFeedbackStatus(error.message, { error: true });
  }
});
workspaceForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentChapter?.hasSourceProvenance) return;
  try {
    const target = rangeSelection();
    queueTranslation.disabled = true;
    clearWorkspaceStatus();
    await request('/api/v1/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        novelId: currentChapter.novelId,
        type: 'translate_chapters',
        target: translationModel.value ? { ...target, model: translationModel.value } : target
      })
    });
    setWorkspaceStatus('Translation job saved.');
    await refreshWorkspace(currentChapter.novelId);
  } catch (error) {
    setWorkspaceStatus(error.message, { error: true });
  } finally {
    queueTranslation.disabled = false;
  }
});
createEpub.addEventListener('click', async () => {
  if (!currentChapter?.hasSourceProvenance) return;
  try {
    const selection = rangeSelection();
    createEpub.disabled = true;
    clearWorkspaceStatus();
    await request(`/api/v1/novels/${encodeURIComponent(currentChapter.novelId)}/exports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selection })
    });
    setWorkspaceStatus('EPUB snapshot saved.');
    await refreshWorkspace(currentChapter.novelId);
  } catch (error) {
    setWorkspaceStatus(error.message, { error: true });
  } finally {
    createEpub.disabled = false;
  }
});
sourceChapterImportForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const state = readerState();
  if (!state) return;
  const novelId = state.novelId;
  const token = sourceChapterImportToken;
  const chapterNumberValue = Number(sourceChapterNumber.value);
  const sourceUrl = sourceChapterUrl.value.trim();
  try {
    importSourceChapter.disabled = true;
    setSourceChapterImportStatus('Finding and importing the source chapter.');
    await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-chapters`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sourceUrl, chapterNumber: chapterNumberValue })
    });
    if (!sourceChapterImportStillSelected(novelId, token)) return;
    await refreshLibrary();
    if (!sourceChapterImportStillSelected(novelId, token)) return;
    await request(`/api/v1/novels/${encodeURIComponent(novelId)}/reading-progress`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chapterNumber: chapterNumberValue })
    });
    if (!sourceChapterImportStillSelected(novelId, token)) return;
    await refreshLibrary();
    if (!sourceChapterImportStillSelected(novelId, token)) return;
    setReaderState(novelId, chapterNumberValue);
    renderLibrary();
    await showChapter(novelId, chapterNumberValue, { focus: true });
  } catch (error) {
    if (sourceChapterImportStillSelected(novelId, token)) setSourceChapterImportStatus(error.message, { error: true });
  } finally {
    if (sourceChapterImportStillSelected(novelId, token)) importSourceChapter.disabled = false;
  }
});
sourceCatalogForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentChapter?.hasSourceProvenance || !sourceBookUrl.value.trim()) return;
  const novelId = currentChapter.novelId;
  const token = workspaceToken;
  const bookUrl = catalogBookUrl(sourceBookUrl.value);
  try {
    discoverSourceCatalog.disabled = true;
    clearWorkspaceStatus();
    sourceBookUrl.value = bookUrl;
    if (isIqiyiChapterUrl(bookUrl)) {
      if (currentChapter.sourceUrl === bookUrl) {
        setWorkspaceStatus('This chapter’s iQiyi source is already verified. Paste an iQiyi book URL to discover the complete catalog.');
        return;
      }
      setWorkspaceStatus('Checking and importing the supplied iQiyi source chapter.');
      await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-chapters`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceUrl: bookUrl, chapterNumber: currentChapter.chapterNumber })
      });
      if (!workspaceStillSelected(novelId, token)) return;
      setWorkspaceStatus('Source chapter verified. Paste an iQiyi book URL to discover the complete catalog.');
      return;
    }
    setWorkspaceStatus('Discovering the complete source catalog. Large novels can take up to five minutes.');
    await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-catalogs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookUrl })
    });
    if (!workspaceStillSelected(novelId, token)) return;
    setWorkspaceStatus('Source catalog saved. Import starts only when you choose it.');
    await refreshWorkspace(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) setWorkspaceStatus(error.message, { error: true });
  } finally {
    if (workspaceStillSelected(novelId, token)) discoverSourceCatalog.disabled = false;
  }
});
sourceIdentityForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const novelId = readerState()?.novelId;
  if (!novelId) return;
  const token = workspaceToken;
  let chapterTitleAliases;
  if (sourceIdentityChapterAliases.value.trim()) {
    try {
      chapterTitleAliases = JSON.parse(sourceIdentityChapterAliases.value);
    } catch {
      setSourceIdentitiesStatus('Chapter title aliases must be valid JSON.', { error: true });
      return;
    }
    if (chapterTitleAliases === null || typeof chapterTitleAliases !== 'object' || Array.isArray(chapterTitleAliases)) {
      setSourceIdentitiesStatus('Chapter title aliases must be a JSON object.', { error: true });
      return;
    }
  }
  const aliases = (value) => value.split(',').map((item) => item.trim()).filter(Boolean);
  const novelTitleAliases = aliases(sourceIdentityTitleAliases.value);
  const authorAliases = aliases(sourceIdentityAuthorAliases.value);
  const input = {
    bookUrl: sourceIdentityBookUrl.value.trim(),
    novelTitle: sourceIdentityTitle.value.trim(),
    ...(novelTitleAliases.length ? { novelTitleAliases } : {}),
    ...(sourceIdentityAuthor.value.trim() ? { author: sourceIdentityAuthor.value.trim() } : {}),
    ...(authorAliases.length ? { authorAliases } : {}),
    ...(chapterTitleAliases === undefined ? {} : { chapterTitleAliases })
  };
  try {
    addSourceIdentity.disabled = true;
    setSourceIdentitiesStatus('Saving trusted source identity.');
    await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-identities`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input)
    });
    if (!workspaceStillSelected(novelId, token)) return;
    sourceIdentityForm.reset();
    sourceIdentityEditor.open = false;
    setSourceIdentitiesStatus('Trusted source identity saved.');
    await refreshSourceIdentities(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) setSourceIdentitiesStatus(error.message, { error: true });
  } finally {
    if (workspaceStillSelected(novelId, token)) addSourceIdentity.disabled = false;
  }
});
sourceIdentityList.addEventListener('click', async (event) => {
  const remove = event.target.closest('[data-source-identity-id]');
  const novelId = readerState()?.novelId;
  if (!remove || remove.disabled || !novelId) return;
  const token = workspaceToken;
  const identityId = remove.dataset.sourceIdentityId;
  if (!window.confirm('Remove this trusted source identity? This cannot be undone.')) return;
  try {
    remove.disabled = true;
    setSourceIdentitiesStatus('Removing trusted source identity.');
    await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-identities/${encodeURIComponent(identityId)}`, { method: 'DELETE' });
    if (!workspaceStillSelected(novelId, token)) return;
    setSourceIdentitiesStatus('Trusted source identity removed.');
    await refreshSourceIdentities(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) setSourceIdentitiesStatus(error.message, { error: true });
  } finally {
    if (workspaceStillSelected(novelId, token)) remove.disabled = false;
  }
});
sourceResolutionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const novelId = readerState()?.novelId;
  if (!novelId || !novelPingChapterUrl.value.trim()) return;
  const token = workspaceToken;
  const novelPingUrl = novelPingChapterUrl.value.trim();
  sourceResolutionForm.reset();
  try {
    resolveSource.disabled = true;
    setSourceResolutionStatus('Checking this chapter against a trusted source.');
    const detail = await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-resolutions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': `reader-resolution-${crypto.randomUUID()}` },
      body: JSON.stringify({ novelPingUrl })
    });
    if (!workspaceStillSelected(novelId, token)) return;
    renderSourceResolution(detail);
    await refreshWorkspace(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) {
      const message = error.retryable
        ? 'This source check is temporarily unavailable. You can try again.'
        : 'This chapter URL cannot be used for source matching.';
      setSourceResolutionStatus(message, { error: true });
    }
  } finally {
    if (workspaceStillSelected(novelId, token)) resolveSource.disabled = false;
  }
});
importResolvedSource.addEventListener('click', async () => {
  const novelId = readerState()?.novelId;
  if (!novelId || !workspaceResolution) return;
  const token = workspaceToken;
  const attemptId = workspaceResolution.id;
  try {
    importResolvedSource.disabled = true;
    setSourceResolutionStatus('Starting source import.');
    await request(`/api/v1/novels/${encodeURIComponent(novelId)}/source-resolutions/${encodeURIComponent(attemptId)}/catalog-import`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `reader-source-import-${crypto.randomUUID()}` }
    });
    if (!workspaceStillSelected(novelId, token)) return;
    setSourceResolutionStatus('Source import started.');
    await refreshWorkspace(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) {
      setSourceResolutionStatus(error.retryable ? 'This source import is temporarily unavailable. You can try again.' : 'This source is no longer ready to import.', { error: true });
    }
  } finally {
    if (workspaceStillSelected(novelId, token)) importResolvedSource.disabled = false;
  }
});
importSourceCatalog.addEventListener('click', async () => {
  if (!currentChapter?.hasSourceProvenance || !workspaceCatalogProgress) return;
  const novelId = currentChapter.novelId;
  const token = workspaceToken;
  const catalogId = workspaceCatalogProgress.id;
  try {
    importSourceCatalog.disabled = true;
    clearWorkspaceStatus();
    await request('/api/v1/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ novelId, type: 'source_import_catalog', target: { catalogId } })
    });
    if (!workspaceStillSelected(novelId, token)) return;
    setWorkspaceStatus('Source import job saved.');
    await refreshWorkspace(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) setWorkspaceStatus(error.message, { error: true });
  } finally {
    if (workspaceStillSelected(novelId, token)) importSourceCatalog.disabled = false;
  }
});
workspaceJobControl.addEventListener('click', async () => {
  if (!currentChapter || !workspaceJobControl.dataset.jobId) return;
  try {
    workspaceJobControl.disabled = true;
    clearWorkspaceStatus();
    await request(`/api/v1/jobs/${encodeURIComponent(workspaceJobControl.dataset.jobId)}/${workspaceJobControl.dataset.action}?novelId=${encodeURIComponent(currentChapter.novelId)}`, { method: 'POST' });
    await refreshWorkspace(currentChapter.novelId);
  } catch (error) {
    setWorkspaceStatus(error.message, { error: true });
  } finally {
    workspaceJobControl.disabled = false;
  }
});
sourceImportJobControl.addEventListener('click', async () => {
  if (!currentChapter || !sourceImportJobControl.dataset.jobId) return;
  const novelId = currentChapter.novelId;
  const token = workspaceToken;
  const jobId = sourceImportJobControl.dataset.jobId;
  const action = sourceImportJobControl.dataset.action;
  try {
    sourceImportJobControl.disabled = true;
    clearWorkspaceStatus();
    await request(`/api/v1/jobs/${encodeURIComponent(jobId)}/${action}?novelId=${encodeURIComponent(novelId)}`, { method: 'POST' });
    if (!workspaceStillSelected(novelId, token)) return;
    await refreshWorkspace(novelId, token);
  } catch (error) {
    if (workspaceStillSelected(novelId, token)) setWorkspaceStatus(error.message, { error: true });
  } finally {
    if (workspaceStillSelected(novelId, token)) sourceImportJobControl.disabled = false;
  }
});
// Details, translation and sources for one novel live apart from the chapter text.
async function openSettings(novelId, chapterNumber, { push = false } = {}) {
  stopTracking();
  endObserver.disconnect();
  hideWorkspace();
  if (push) setReaderState(novelId, chapterNumber, { settings: true });
  const entry = novels.find((novel) => novel.id === novelId);
  settingsTitle.textContent = entry?.title ?? '';
  showView('settings');
  renderLibrary();
  settingsTitle.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  void loadDetails({ id: novelId, title: entry?.title ?? '' });
  void loadLearnedNames(novelId);
  try {
    currentChapter = await request(`${novelPath(novelId)}/chapters/${chapterNumber}`);
    showWorkspace(currentChapter);
    void loadTranslationSettings(novelId, currentChapter.needsTranslation);
  } catch (error) {
    // A novel with no chapters yet is set up from its source.
    currentChapter = null;
    void loadTranslationSettings(novelId, true);
    showWorkspace({ novelId, chapterNumber, hasSourceProvenance: false, nextChapterNumber: null }, { setup: true });
    if (error.message !== 'chapter not found') setWorkspaceStatus(error.message, { error: true });
  }
}

function openRoute(state) {
  return inSettings() ? openSettings(state.novelId, state.chapter) : showChapter(state.novelId, state.chapter, { focus: true });
}

const reading = window.inkTrailReading;
const readingForm = document.querySelector('#reading-form');
let readingSettings = reading.load();
for (const [name, choices] of Object.entries(reading.OPTIONS)) readingForm.elements[name].replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
function showReadingSettings() {
  for (const name of Object.keys(reading.OPTIONS)) readingForm.elements[name].value = readingSettings[name];
  const { text, background } = reading.colors(readingSettings);
  readingForm.elements.text.value = text;
  readingForm.elements.background.value = background;
  reading.apply(readingSettings);
}
function updateReading(changes) {
  readingSettings = { ...readingSettings, ...changes };
  reading.save(readingSettings);
  showReadingSettings();
}
function changeReading(event) {
  const { name, value } = event.target;
  if (name === 'text' || name === 'background') {
    const { text, background } = reading.colors(readingSettings);
    updateReading({ text, background, [name]: value, theme: 'custom' });
  } else if (name) updateReading({ [name]: value });
}
readingForm.addEventListener('change', changeReading);
readingForm.addEventListener('input', (event) => { if (event.target.type === 'color') changeReading(event); });
document.querySelector('#reading-reset').addEventListener('click', () => updateReading(reading.DEFAULTS));
reading.systemDark.addEventListener('change', () => { if (readingSettings.theme === 'system') showReadingSettings(); });
showReadingSettings();
document.querySelector('#open-settings').addEventListener('click', () => { const state = readerState(); if (state) void openSettings(state.novelId, state.chapter, { push: true }); });
document.querySelector('#settings-back').addEventListener('click', async () => {
  const state = readerState();
  if (!state) return;
  setReaderState(state.novelId, state.chapter);
  try { await showChapter(state.novelId, state.chapter, { focus: true }); } catch (error) { showReaderMessage('No chapters yet', 'This novel has no readable chapter yet.'); }
});
window.addEventListener('keydown', (event) => { if (reader.hidden || event.target.matches('input, textarea, select, button:not(.bookmark-paragraph), a, [contenteditable]')) return; if (event.key === 'ArrowLeft') navigate('previous'); if (event.key === 'ArrowRight') navigate('next'); });
home.addEventListener('click', (event) => { const button = event.target.closest('[data-novel-id]'); if (button) openNovel(button.dataset.novelId); });
document.querySelector('#show-home').addEventListener('click', () => { window.history.pushState({}, '', '/'); void showHome(); });
libraryFilters.addEventListener('submit', (event) => event.preventDefault());
libraryFilters.addEventListener('change', renderShelves);
librarySearch.addEventListener('input', () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => refreshShelf().catch((error) => { homeStatus.textContent = error.message; }), 250);
});
window.addEventListener('scroll', () => {
  window.clearTimeout(positionTimer);
  const chapter = reader.hidden ? null : currentChapter;
  if (chapter) positionTimer = window.setTimeout(() => savePosition(chapter), 500);
}, { passive: true });
window.addEventListener('popstate', async () => { stopTracking(); const state = readerState(); if (!state) return showHome(); try { await openRoute(state); renderLibrary(); } catch (error) { showReaderMessage('Chapter unavailable', error.message); } });

try {
  await refreshLibrary();
  const state = readerState();
  if (state && inSettings()) await openSettings(state.novelId, state.chapter);
  else if (state) await showChapter(state.novelId, state.chapter);
  else await showHome();
} catch (error) {
  const state = readerState();
  if (state && error.message === 'chapter not found') showReaderMessage('No chapters yet', 'This novel has no readable chapter yet.');
  else { showView('reader'); libraryStatus.textContent = error.message; }
}
