import { expect, test } from '@playwright/test';

// The paste box is the one way in: a Chinese link adds the novel, a NovelPing link follows it once paired.
test('a pasted link adds a novel, pairs NovelPing once and checks for new chapters', async ({ page }, testInfo) => {
  const bookId = testInfo.project.name === 'desktop-chromium' ? '7101' : '7102';
  const book = `https://www.piaotia.com/html/1/${bookId}/`;
  const slug = `farm-${testInfo.project.name}`;
  const linkBox = page.getByLabel('Add or open a novel');
  const open = page.locator('#link-form').getByRole('button', { name: 'Open' });
  await page.goto('/');

  await linkBox.fill(`${book}102.html`);
  await open.click();
  await expect(page.getByRole('heading', { name: /倒霉的身份/ })).toBeVisible();
  await expect(page).toHaveURL(/\?novel=[^&]+&chapter=2$/);
  await expect(page.locator('#link-form .link-status')).toHaveText('Importing 4 more chapters in the background.');
  const novelId = new URL(page.url()).searchParams.get('novel');
  await expect(page.locator(`#library [data-novel-id="${novelId}"]`).first()).toBeVisible();

  await linkBox.fill(`https://novelping.com/book/${slug}/chapter-3-woke-up`);
  await open.click();
  const sourceBox = page.locator('#link-form').getByLabel('Chinese chapter link for the same chapter');
  await expect(sourceBox).toBeVisible();
  await expect(page.locator('#link-form .link-status')).toContainText(/is not on your shelf yet/);
  await sourceBox.fill(`${book}103.html`);
  await open.click();
  await expect(page.getByRole('heading', { name: /醒了/ })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?novel=${novelId}&chapter=3$`));
  await expect(sourceBox).toBeHidden();

  await linkBox.fill(`https://novelping.com/book/${slug}/chapter-1`);
  await open.click();
  await expect(page.getByRole('heading', { name: /穿了/ })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?novel=${novelId}&chapter=1$`));

  await page.getByRole('button', { name: 'Novel settings' }).click();
  await page.getByRole('button', { name: 'Check for new chapters' }).click();
  await expect(page.locator('#source-update-status')).toHaveText(/^No new chapters\. The source lists 5\./);
  await page.screenshot({ path: testInfo.outputPath('settings-source.png'), fullPage: true });
});
