import { expect, test } from '@playwright/test';

// Chapters of one fixture Kujiang book per test and project. A chapter id starting with 7 and ending in 8 translates
// slowly; one ending in 9 fails as if Ollama were unavailable.
// Kujiang chapter ids are site-wide, so each carries its book id; slow and failing chapters keep the 7 prefix and
// mode suffix the fixture server reads.
function bookChapters(testInfo, bookSeed, chapters) {
  const book = (testInfo.project.name === 'desktop-chromium' ? 930000 : 940000) + bookSeed;
  return chapters.map((chapter) => {
    const [prefix, index, mode] = typeof chapter === 'number' ? ['', chapter, ''] : ['7', chapter.index, chapter.mode];
    return `https://www.kujiang.com/book/${book}/${prefix}${book}${index}${mode}`;
  });
}

async function seedSourced(request, title, sourceUrls) {
  const novel = await (await request.post('/api/v1/novels', { data: { title } })).json();
  for (const [index, sourceUrl] of sourceUrls.entries()) {
    const imported = await request.post(`/api/v1/novels/${novel.id}/source-chapters`, { data: { sourceUrl, chapterNumber: index + 1 } });
    expect(imported.ok(), await imported.text()).toBeTruthy();
  }
  return novel.id;
}

const translated = async (request, novelId, number) => Boolean((await (await request.get(`/api/v1/novels/${novelId}/chapters/${number}`)).json()).translationRevisionId);

test('opening an untranslated chapter translates it, then the next two', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Read on open', bookChapters(testInfo, 1, [1, 2, 3, 4]));
  await page.goto(`/?novel=${novelId}&chapter=1`);

  await expect(page.locator('#translating-status')).toHaveText('Translating this chapter. The Chinese text shows until the English is ready.');
  await expect(page.locator('#chapter-text')).toContainText('夜色落在城墙上');
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  await expect(page.locator('#translating')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Report a translation issue' })).toBeVisible();
  await expect.poll(() => translated(page.request, novelId, 3)).toBe(true);
  expect(await translated(page.request, novelId, 4)).toBe(false);

  // The next chapter is already English when the reader gets there, so nothing waits.
  await page.getByRole('button', { name: 'Next chapter' }).last().click();
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  await expect(page.locator('#translating')).toBeHidden();
  await expect.poll(() => translated(page.request, novelId, 4)).toBe(true);
});

test('a failed translation says why and can be tried again', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Ollama down', bookChapters(testInfo, 2, [{ index: 1, mode: '9' }]));
  await page.goto(`/?novel=${novelId}&chapter=1`);

  await expect(page.locator('#translating-status')).toHaveText('Translation stopped: fixture translation provider unavailable.');
  await expect(page.locator('#chapter-text')).toContainText('E2E_UNAVAILABLE_TRANSLATION');
  await expect(page.getByRole('button', { name: 'Report a translation issue' })).toBeHidden();
  const retried = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/chapters/1/reading'));
  await page.getByRole('button', { name: 'Try again' }).click();
  await retried;
  await expect(page.locator('#translating-status')).toHaveText('Translation stopped: fixture translation provider unavailable.');
  await page.screenshot({ path: testInfo.outputPath('translation-failed.png') });
});

test('a chapter with no Chinese source says it cannot be translated', async ({ page }) => {
  const novel = await (await page.request.post('/api/v1/novels', { data: { title: 'No source' } })).json();
  await page.request.post(`/api/v1/novels/${novel.id}/chapters`, { data: { chapterNumber: 1, title: '第一章', originalText: '没有来源的章节。' } });
  await page.goto(`/?novel=${novel.id}&chapter=1`);

  await expect(page.locator('#translating-status')).toHaveText('Translation stopped: this chapter has no Chinese source to translate from.');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();
  await expect(page.locator('#chapter-text')).toContainText('没有来源的章节。');
});

test('a translation that finishes after the reader moves on does not replace the newer chapter', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Moved on', bookChapters(testInfo, 3, [{ index: 1, mode: '8' }, 2]));
  await page.goto(`/?novel=${novelId}&chapter=1`);
  await expect(page.locator('#translating')).toBeVisible();

  await page.getByRole('button', { name: 'Next chapter' }).last().click();
  await expect(page).toHaveURL(new RegExp(`chapter=2$`));
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  // Opening chapter 2 replaced chapter 1's window, so chapter 1 is asked for again to make it finish.
  await page.request.post(`/api/v1/novels/${novelId}/chapters/1/reading`);
  await expect.poll(() => translated(page.request, novelId, 1), { timeout: 10_000 }).toBe(true);
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  await expect(page).toHaveURL(new RegExp(`chapter=2$`));
  await expect(page.locator('#chapter-text')).not.toContainText('E2E_SLOW_TRANSLATION');
});

test('the English replaces the Chinese without moving the reader off their paragraph', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Keep my place', bookChapters(testInfo, 4, [{ index: 1, mode: '6' }]));
  // The chapter opens at an earlier saved place; the reader then reads on before the English is ready.
  await page.request.patch(`/api/v1/novels/${novelId}/reading-progress`, { data: { chapterNumber: 1, sourceParagraph: 5 } });
  await page.goto(`/?novel=${novelId}&chapter=1`);
  await expect(page.locator('#translating')).toBeVisible();
  await page.locator('#chapter-text p').nth(20).evaluate((paragraph) => paragraph.scrollIntoView({ block: 'start' }));

  await expect(page.locator('#chapter-text p').first()).toContainText('Fixture translation 1.', { timeout: 10_000 });
  const top = await page.evaluate(() => [...document.querySelectorAll('#chapter-text p')].findIndex((paragraph) => paragraph.getBoundingClientRect().bottom > 40));
  expect(top).toBe(20);
});
