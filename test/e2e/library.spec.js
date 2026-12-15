import { spawn } from 'node:child_process';
import { makeEpub } from '../fixtures/make-epub.js';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, test } from '@playwright/test';

// A private server on its own data directory, so the test can stop and restart it.
async function startServer(dataDirectory, port) {
  const child = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, INKTRAIL_DATA_DIR: dataDirectory, PORT: String(port) } });
  const [line] = await once(createInterface({ input: child.stdout }), 'line');
  return { url: line.replace('INKTRAIL_READY ', ''), stop: async () => { child.kill('SIGTERM'); await once(child, 'exit'); } };
}

test('a bookmark and the reading position survive a server restart', async ({ page }, testInfo) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'inktrail-library-e2e-'));
  let server = await startServer(dataDirectory, 0);
  const port = Number(new URL(server.url).port);
  try {
    const post = async (path, data) => (await page.request.post(`${server.url}${path}`, { data })).json();
    const novel = await post('/api/v1/novels', { title: `战神 Restart ${testInfo.project.name}` });
    const originalText = Array.from({ length: 90 }, (_, index) => `Paragraph ${index + 1} of the first chapter, long enough to fill a line or two of the page.`).join('\n\n');
    await post(`/api/v1/novels/${novel.id}/chapters`, { chapterNumber: 1, title: 'First', originalText });

    await page.goto(`${server.url}/`);
    await page.getByRole('button', { name: `Open ${novel.title}` }).click();
    await page.getByRole('button', { name: 'Bookmark paragraph 20', exact: true }).click();
    await page.getByLabel(/^Note for /).fill('the turning point');
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page.getByText('Note saved.')).toBeVisible();
    const saved = page.waitForResponse((response) => response.url().endsWith('/reading-progress') && response.request().postDataJSON().sourceParagraph === 29);
    await page.locator('#chapter-text p').nth(29).evaluate((node) => node.scrollIntoView());
    await saved;

    await server.stop();
    server = await startServer(dataDirectory, port);

    await page.goto(`${server.url}/`);
    await page.getByRole('searchbox', { name: 'Search the catalog' }).fill('战神');
    await expect(page.locator('.shelf-card')).toHaveCount(1);
    await page.getByRole('button', { name: `Resume ${novel.title}` }).click();
    await expect(page.locator('#chapter-text p').nth(29)).toBeInViewport();
    await expect(page.locator('#chapter-text p').nth(0)).not.toBeInViewport();

    await page.getByRole('button', { name: 'Library home' }).click();
    await expect(page.locator('#all-bookmark-list').getByLabel(/^Note for /)).toHaveValue('the turning point');
    await page.locator('#all-bookmark-list').getByRole('link', { name: /paragraph 20$/ }).click();
    await expect(page.locator('#chapter-text p').nth(19)).toBeInViewport();
  } finally {
    await server.stop();
    await rm(dataDirectory, { recursive: true, force: true });
  }
});

test('novel details are fetched, edited and shown on the shelf', async ({ page }, testInfo) => {
  const book = testInfo.project.name.startsWith('mobile') ? '8801' : '8802';
  const title = `Details ${testInfo.project.name}`;
  const novel = await (await page.request.post('/api/v1/novels', { data: { title } })).json();
  const bookUrl = `https://www.kujiang.com/book/${book}`;
  expect((await page.request.post(`/api/v1/novels/${novel.id}/source-catalogs`, { data: { bookUrl } })).ok()).toBeTruthy();

  await page.goto('/');
  await page.getByRole('button', { name: `Settings for ${title}` }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  const dialog = page.getByRole('region', { name: 'Novel details' });
  await dialog.getByRole('button', { name: 'Refresh details from source' }).click();
  await expect(dialog.getByText('测试作者')).toBeVisible();
  await expect(dialog.getByText('Machine translation of the source summary.')).toBeVisible();
  await expect(dialog.getByRole('img', { name: `Cover of ${title}` })).toBeVisible();

  await dialog.getByLabel(`English name for 无敌流${book}`).fill('Overpowered');
  await dialog.getByRole('button', { name: 'Add tag' }).click();
  await expect(dialog.getByRole('region', { name: 'Unrecognized tags' })).toBeHidden();

  await dialog.getByText('Edit details').click();
  await dialog.getByLabel('Written by').fill('Hand Written');
  await dialog.getByRole('button', { name: 'Save details' }).click();
  await expect(dialog.locator('dd', { hasText: 'Hand Written' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('details.png') });
  await page.getByRole('button', { name: 'Library home' }).click();
  await expect(page.locator('.shelf-card', { hasText: title })).toContainText('Hand Written');
  await page.waitForLoadState('networkidle');
  await page.locator('.shelf-card', { hasText: title }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('shelf.png') });
});

test('an EPUB is reviewed, imported and read from its first chapter', async ({ page }, testInfo) => {
  const title = `Imported ${testInfo.project.name}`;
  const buffer = makeEpub({ title, chapters: [['Chapter 12: Arrival', `Words for ${testInfo.project.name}.`], ['Chapter 13: Departure', 'The end.']] });
  await page.goto('/');
  await page.getByLabel('Import an English EPUB').setInputFiles({ name: 'book.epub', mimeType: 'application/epub+zip', buffer });
  const review = page.getByRole('region', { name: 'Import a book' });
  await expect(review.getByText('2 new, 0 already there.')).toBeVisible();
  await review.getByLabel('Title').fill(`${title} renamed`);
  await review.screenshot({ path: testInfo.outputPath('epub-review.png') });
  await review.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(review.getByText('Imported 2 chapters.')).toBeVisible();
  await page.getByRole('button', { name: `Open ${title} renamed` }).click();
  await expect(page.getByRole('heading', { name: 'Chapter 12: Arrival' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Translation workspace' })).toBeHidden();
  await expect(page.getByText('English translation unavailable')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Chapter 12: Arrival' })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('epub-reader.png') });
});

test('a chapter search result opens at the passage without moving the saved place', async ({ page }, testInfo) => {
  const word = testInfo.project.name.startsWith('mobile') ? 'quillfeather' : 'inkstone';
  const filler = (label) => Array.from({ length: 40 }, (_, index) => `${label} filler paragraph ${index}.`);
  const buffer = makeEpub({ title: `Search ${word}`, chapters: [['Chapter 1: Start', ...filler('First')], ['Chapter 2: Later', ...filler('Second'), `The ${word} lay on the desk.`, ...filler('After')]] });
  const { novelId } = await (await page.request.post('/api/v1/epub-imports', { headers: { 'content-type': 'application/epub+zip' }, data: buffer })).json();
  const saved = async () => (await (await page.request.get(`/api/v1/novels/${novelId}`)).json()).readingProgress;

  await page.goto('/');
  await page.getByLabel('Words to find').fill(word);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('#find-results mark')).toHaveText(word);
  await page.locator('#find').screenshot({ path: testInfo.outputPath('find.png') });
  await page.getByRole('link', { name: `Search ${word}, Chapter 2: Later` }).click();
  await expect(page.getByText(`The ${word} lay on the desk.`)).toBeInViewport();
  await expect(page.getByText('Your saved place has not moved.')).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('peek.png') });
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1_000);
  expect(await saved()).toBeNull();
  const opened = new URL(page.url());
  opened.searchParams.set('p', '0');
  await page.goto(opened.href);
  await expect(page.locator('#chapter-title')).toBeInViewport();
  await page.goBack();

  await page.goBack();
  await expect(page.getByLabel('Words to find')).toHaveValue(word);
  await expect(page.getByRole('link', { name: `Search ${word}, Chapter 2: Later` })).toBeInViewport();
  await page.getByRole('link', { name: `Search ${word}, Chapter 2: Later` }).click();
  await page.getByRole('button', { name: 'Read from here' }).click();
  await expect.poll(async () => (await saved())?.chapterNumber).toBe(2);
});

test('the library can be backed up from the home page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.locator('#backup-status')).toContainText(/Saved \d+ MB to .+-backups/);
});
