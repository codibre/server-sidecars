import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { precompressStaticAssets } from '../../src/precompress-static-assets.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function makeFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-'));
  tempDirs.push(root);
  const staticDir = path.join(root, 'static', 'chunks');
  await fs.mkdir(staticDir, { recursive: true });
  const file = path.join(staticDir, 'app.js');
  await fs.writeFile(file, 'console.log("ok");'.repeat(200));
  return root;
}

describe('precompressStaticAssets', () => {
  it('writes gzip and brotli sidecars when beneficial', async () => {
    const distDir = await makeFixture();
    const result = await precompressStaticAssets({
      distDir,
      algorithms: ['gzip', 'brotli'],
      threshold: 1,
    });

    expect(result.files).toBe(1);
    expect(result.sidecars).toBeGreaterThanOrEqual(1);

    const base = path.join(distDir, 'static', 'chunks', 'app.js');
    const hasGz = await fs
      .stat(`${base}.gz`)
      .then(() => true)
      .catch(() => false);
    const hasBr = await fs
      .stat(`${base}.br`)
      .then(() => true)
      .catch(() => false);
    expect(hasGz || hasBr).toBe(true);
  });
});
