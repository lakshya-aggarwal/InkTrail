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

for (const [view, seed] of [['reading', 4], ['compare', 5]]) test(`the English replaces the Chinese without moving the reader off their paragraph (${view} view)`, async ({ page }, testInfo) => {
  await page.addInitScript((value) => localStorage.setItem('inktrail.reading', JSON.stringify({ view: value })), view);
  const novelId = await seedSourced(page.request, 'Keep my place', bookChapters(testInfo, seed, [{ index: 1, mode: '6' }]));
  // The chapter opens at an earlier saved place; the reader then reads on before the English is ready.
  await page.request.patch(`/api/v1/novels/${novelId}/reading-progress`, { data: { chapterNumber: 1, sourceParagraph: 5 } });
  await page.goto(`/?novel=${novelId}&chapter=1`);
  await expect(page.locator('#translating')).toBeVisible();
  await page.locator('#chapter-text p').nth(20).evaluate((paragraph) => paragraph.scrollIntoView({ block: 'start' }));

  await expect(page.locator('#chapter-text p').first()).toContainText('Fixture translation 1.', { timeout: 10_000 });
  const top = await page.evaluate(() => [...document.querySelectorAll('#chapter-text p')].findIndex((paragraph) => paragraph.getBoundingClientRect().bottom > 40));
  expect(top).toBe(20);
  if (view === 'compare') await expect(page.locator('#chapter-text p').nth(20).locator('.source-text')).toBeVisible();
});

test('reading settings change the theme and view, survive a reload and reset', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Settings', bookChapters(testInfo, 6, [1]));
  await page.goto(`/?novel=${novelId}&chapter=1`);
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.getByText('Reading settings').click();
  await page.getByLabel('Theme').selectOption('night');
  await page.getByLabel('Text size').selectOption('24px');
  await page.getByLabel('View', { exact: true }).selectOption('compare');
  expect(await background()).toBe('rgb(20, 20, 20)');
  await expect(page.locator('#chapter-text p').first().locator('.source-text')).toHaveText('夜色落在城墙上，远处的灯火仍未熄灭。');

  await page.reload();
  await expect(page.locator('#chapter-text p').first().locator('.source-text')).toBeVisible();
  expect(await background()).toBe('rgb(20, 20, 20)');
  await expect(page.locator('#chapter-text')).toHaveCSS('font-size', '24px');

  await page.getByText('Reading settings').click();
  await page.getByLabel('Background').fill('#336699');
  await expect(page.getByLabel('Theme')).toHaveValue('custom');
  expect(await background()).toBe('rgb(51, 102, 153)');
  await page.getByRole('button', { name: 'Reset' }).click();
  expect(await background()).toBe('rgb(245, 241, 231)');
  await expect(page.locator('#chapter-text p').first().locator('.source-text')).toBeHidden();
});

test('a chapter whose English misses an approved name shows the checks that need review', async ({ page }, testInfo) => {
  // A chapter id starting with 7 and ending in 5 holds 林雪, 叶无缺 and 天剑宗; the fixture English names none of them.
  const book = (testInfo.project.name === 'desktop-chromium' ? 930000 : 940000) + 7;
  const novelId = await seedSourced(page.request, 'Checks', [`https://www.kujiang.com/book/${book}/7${book}15`]);
  await page.request.post(`/api/v1/novels/${novelId}/chapters/1/translations`);
  await expect.poll(async () => (await (await page.request.get(`/api/v1/novels/${novelId}/learned-names`)).json()).items.length, { timeout: 20_000 }).toBe(3);
  const approved = await page.request.post(`/api/v1/novels/${novelId}/learned-names/approve`, { data: { sourceTerm: '天剑宗', rendering: 'Heavenly Sword Sect' } });
  expect(approved.ok(), await approved.text()).toBeTruthy();

  await page.goto(`/?novel=${novelId}&chapter=1`);
  const checks = page.locator('#chapter-warnings');
  await expect(checks.locator('summary')).toHaveText('1 check needs review');
  await checks.locator('summary').click();
  await expect(checks).toContainText('Paragraph 2 may not use Heavenly Sword Sect for 天剑宗.');
});

test('the chapter box goes to a chapter by the number in its title or by part of its title', async ({ page }) => {
  const novel = await (await page.request.post('/api/v1/novels', { data: { title: 'Jump' } })).json();
  const titles = ['Chapter 1: Arrival', 'Chapter 2: The Gate', 'Author note', 'Chapter 3: Lamp Fire', 'Chapter 4: Return'];
  for (const [index, title] of titles.entries()) {
    await page.request.post(`/api/v1/novels/${novel.id}/chapters`, { data: { chapterNumber: index + 1, title, originalText: `Text of ${title}` } });
  }
  await page.goto(`/?novel=${novel.id}&chapter=1`);
  const jump = page.getByRole('combobox', { name: 'Go to chapter' }).first();

  // "Chapter 3" in its title is the fourth chapter.
  await jump.fill('3');
  await jump.press('Enter');
  await expect(page).toHaveURL(new RegExp(`chapter=4$`));
  await expect(page.locator('#chapter-title')).toHaveText('Chapter 3: Lamp Fire');

  // A suggestion picked from the list goes there at once, as the browser reports a replaced value.
  const bottom = page.getByRole('combobox', { name: 'Go to chapter' }).last();
  await bottom.fill('gate');
  await expect(page.locator('#chapter-jump-list option')).toHaveAttribute('value', 'Chapter 2: The Gate');
  await bottom.evaluate((input) => {
    input.value = 'Chapter 2: The Gate';
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
  });
  await expect(page).toHaveURL(new RegExp(`chapter=2$`));

  // Typing "Chapter 1" on the way to "Chapter 10" does not jump early.
  await page.request.post(`/api/v1/novels/${novel.id}/chapters`, { data: { chapterNumber: 6, title: 'Chapter 1', originalText: 'Text of a bare title' } });
  await page.request.post(`/api/v1/novels/${novel.id}/chapters`, { data: { chapterNumber: 7, title: 'Chapter 10', originalText: 'Text of another bare title' } });
  await jump.fill('Chapter');
  await expect(page.locator('#chapter-jump-list option[value="Chapter 1"]')).toHaveCount(1);
  // A jump clears the box as it happens, so text still in the box means no jump.
  await jump.pressSequentially(' 1');
  await expect(jump).toHaveValue('Chapter 1');
  await jump.pressSequentially('0');
  await expect(page).toHaveURL(new RegExp(`chapter=2$`));
  await jump.press('Enter');
  await expect(page).toHaveURL(new RegExp(`chapter=7$`));

  await jump.fill('nothing like this');
  await jump.press('Enter');
  await expect(page.locator('#reader-status')).toHaveText('No chapter matches "nothing like this".');
});

test('the chapter names its model and links its Chinese source, and the shelf says when it was last opened', async ({ page }, testInfo) => {
  const [sourceUrl] = bookChapters(testInfo, 8, [1]);
  const novelId = await seedSourced(page.request, 'Chapter facts', [sourceUrl]);
  await page.goto(`/?novel=${novelId}&chapter=1`);
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  await expect(page.locator('#chapter-info')).toHaveText('Translated with fixture-model. Chinese source');
  await expect(page.getByRole('link', { name: 'Chinese source' })).toHaveAttribute('href', sourceUrl);

  await page.getByRole('button', { name: 'Library home' }).click();
  await expect(page.getByRole('region', { name: 'Continue reading' })).toContainText(/Opened \w{3} \d{1,2}, \d{4}/);
});

test('novel context lists who is in the chapter and carries on from the nearest earlier chapter', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Context', bookChapters(testInfo, 9, [1, 2, 3]));
  await page.goto(`/?novel=${novelId}&chapter=1`);
  await expect(page.locator('#chapter-text')).toContainText('Fixture translation 1.');
  await page.getByText('Novel context', { exact: true }).click();
  await expect(page.locator('#context-status')).toHaveText('');
  await page.getByLabel('Build context for each chapter I open').check();

  await expect(page.locator('#context-status')).toHaveText('Started fresh at this chapter.');
  // The sect came back in Chinese and was put into English before it was shown.
  await expect(page.locator('#context-characters')).toHaveText('Fixture Hero - Cultivation: Saint; sect: Azure Cloud Sect; relation: Protagonist');
  await expect(page.locator('#context-location')).toHaveText('Fixture Valley');
  await page.screenshot({ path: testInfo.outputPath('novel-context.png') });

  await expect.poll(() => translated(page.request, novelId, 3)).toBe(true);
  await page.goto(`/?novel=${novelId}&chapter=3`);
  await expect(page.getByLabel('Build context for each chapter I open')).toBeChecked();
  await expect(page.locator('#context-status')).toHaveText('Carried on from chapter 1, the nearest earlier chapter with context, so some facts may be out of date.');
  await expect(page.locator('#context-location')).toHaveText('Fixture Valley, further in');

  await page.getByText('Novel context', { exact: true }).click();
  await expect(page.locator('#context-details')).toBeVisible();
  await page.getByLabel('Build context for each chapter I open').uncheck();
  await expect(page.locator('#context-details')).toBeHidden();
  await expect(page.locator('#context-status')).toHaveText('');
});

test('a novel keeps its own model and style notes, and chapters opened after are translated with them', async ({ page }, testInfo) => {
  const novelId = await seedSourced(page.request, 'Own model', bookChapters(testInfo, 10, [1]));
  await page.goto(`/?novel=${novelId}&chapter=1&view=settings`);
  const section = page.getByRole('region', { name: 'Translation' });
  await expect(section.getByLabel('Model for this novel')).toHaveValue('');
  await expect(section.getByLabel('Model for this novel').locator('option').first()).toHaveText('Default (fixture-model)');
  await expect(page.locator('#chapter-ranges')).not.toHaveAttribute('open');

  await section.getByLabel('Model for this novel').selectOption('fixture-large');
  await section.getByLabel('Style notes').fill('  Keep 神 as God.  ');
  await section.getByRole('button', { name: 'Save translation settings' }).click();
  await expect(page.locator('#translation-settings-status')).toHaveText('Saved. Chapters translated from now on use these settings.');
  await page.screenshot({ path: testInfo.outputPath('translation-settings.png'), fullPage: true });

  await page.reload();
  await expect(section.getByLabel('Model for this novel')).toHaveValue('fixture-large');
  await expect(section.getByLabel('Style notes')).toHaveValue('Keep 神 as God.');

  await page.locator('#chapter-ranges > summary').click();
  await expect(page.getByLabel('Ollama model')).toHaveValue('fixture-large');

  // Another novel opened in the same page starts from the default, not the last novel's model.
  const otherId = await seedSourced(page.request, 'Default model', bookChapters(testInfo, 11, [1]));
  await page.reload();
  await page.locator(`#library [data-novel-id="${otherId}"]`).click();
  await page.locator('#open-settings').click();
  await expect(section.getByLabel('Model for this novel')).toHaveValue('');
  await page.locator('#chapter-ranges > summary').click();
  await expect(page.getByLabel('Ollama model')).toHaveValue('fixture-model');

  await page.locator(`#library [data-novel-id="${novelId}"]`).click();
  await expect(page.locator('#chapter-info')).toHaveText('Translated with fixture-large. Chinese source');
});
