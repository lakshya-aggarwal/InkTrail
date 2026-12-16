import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/app.js';

test('two backups asked for at once share one backup instead of failing', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inktrail-backup-'));
  // Backups go beside the data folder, so the data folder sits inside the temporary one.
  await mkdir(join(directory, 'data'));
  const app = await createApp({ databasePath: join(directory, 'data', 'inktrail.sqlite') });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const backUp = () => fetch(`http://127.0.0.1:${app.server.address().port}/api/v1/backups`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

  const [first, second] = await Promise.all([backUp(), backUp()]);
  assert.deepEqual([first.status, second.status], [201, 201]);
  assert.deepEqual(await second.json(), await first.json());
  assert.equal((await backUp()).status, 201, 'a later backup runs on its own');
});
