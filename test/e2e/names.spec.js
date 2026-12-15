import { expect, test } from '@playwright/test';

// Fixture Kujiang chapters whose id starts with 7 and ends in 5 hold the names 林雪, 叶无缺 and 天剑宗.
// Kujiang chapter ids are site-wide, so each carries its own book id.
function nameChapters(testInfo, bookSeed, count) {
  const book = (testInfo.project.name === 'desktop-chromium' ? 950000 : 960000) + bookSeed;
  return Array.from({ length: count }, (_, index) => `https://www.kujiang.com/book/${book}/7${book}${index + 1}5`);
}

async function translatedNovel(request, title, sourceUrls) {
  const novel = await (await request.post('/api/v1/novels', { data: { title } })).json();
  for (const [index, sourceUrl] of sourceUrls.entries()) {
    const imported = await request.post(`/api/v1/novels/${novel.id}/source-chapters`, { data: { sourceUrl, chapterNumber: index + 1 } });
    expect(imported.ok(), await imported.text()).toBeTruthy();
    const translated = await request.post(`/api/v1/novels/${novel.id}/chapters/${index + 1}/translations`);
    expect(translated.ok(), await translated.text()).toBeTruthy();
  }
  return novel.id;
}

const learnedNames = async (request, novelId) => (await (await request.get(`/api/v1/novels/${novelId}/learned-names`)).json()).items;
const waitingNames = async (request, novelId) => (await learnedNames(request, novelId)).map((item) => item.sourceTerm).sort();

test('names found in new chapters can be approved, edited or rejected in novel settings', async ({ page }, testInfo) => {
  const novelId = await translatedNovel(page.request, 'Names to learn', nameChapters(testInfo, 1, 3));
  // Learning runs in the background once nothing is being translated, one chapter at a time: wait for all three.
  await expect.poll(async () => (await learnedNames(page.request, novelId)).map((item) => `${item.sourceTerm} ${item.chapterCount}`).sort(), { timeout: 20_000 })
    .toEqual(['叶无缺 3', '天剑宗 3', '林雪 3']);

  await page.goto(`/?novel=${novelId}&chapter=1&view=settings`);
  const section = page.getByRole('region', { name: 'Names to review' });
  await expect(section.getByRole('textbox', { name: 'English for 林雪' })).toHaveValue('Lin Xue');
  await expect(section).toContainText('name · female · seen in 3 chapters');
  await expect(section).toContainText('sect · seen in 3 chapters');
  await page.screenshot({ path: testInfo.outputPath('names-to-review.png'), fullPage: true });

  await section.getByRole('textbox', { name: 'English for 天剑宗' }).fill('Sky Sword Sect');
  await section.getByRole('button', { name: 'Approve 天剑宗' }).click();
  await expect(section.getByRole('textbox', { name: 'English for 天剑宗' })).toBeHidden();

  await section.getByRole('button', { name: 'Reject 叶无缺' }).click();
  await expect(section.getByRole('textbox', { name: 'English for 叶无缺' })).toBeHidden();

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Approve 1 consistent name with their suggested English?');
    void dialog.accept();
  });
  await section.getByRole('button', { name: 'Approve 1 consistent name' }).click();
  await expect(section).toBeHidden();

  const memory = (await (await page.request.get(`/api/v1/novels/${novelId}/verified-memory`)).json()).items;
  expect(memory.map(({ sourceTerm, preferredRendering, semanticScope }) => [sourceTerm, preferredRendering, semanticScope]).sort()).toEqual([
    ['天剑宗', 'Sky Sword Sect', 'sect'],
    ['林雪', 'Lin Xue', 'name']
  ]);
});

test('a rendering with Chinese in it is refused with a reason', async ({ page }, testInfo) => {
  const novelId = await translatedNovel(page.request, 'Names refused', nameChapters(testInfo, 2, 1));
  await expect.poll(() => waitingNames(page.request, novelId), { timeout: 20_000 }).toContain('林雪');

  await page.goto(`/?novel=${novelId}&chapter=1&view=settings`);
  const section = page.getByRole('region', { name: 'Names to review' });
  await section.getByRole('textbox', { name: 'English for 林雪' }).fill('林 Xue');
  await section.getByRole('button', { name: 'Approve 林雪' }).click();
  await expect(page.locator('#learned-names-status')).toHaveText('rendering must be English text of at most 60 characters');
  await expect(section.getByRole('textbox', { name: 'English for 林雪' })).toBeVisible();
});
