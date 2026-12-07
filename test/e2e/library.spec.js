import { spawn } from 'node:child_process';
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
    await page.getByRole('searchbox').fill('战神');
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
