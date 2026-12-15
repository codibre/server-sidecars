import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runEncfoldCli } from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('e2e: encfold CLI postbuild', () => {
  it('prints help', () => {
    const run = runEncfoldCli(process.cwd(), ['--help']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('encfold postbuild');
  });

  it('exits 1 when .next/static has no compressible files (Next postbuild contract)', async () => {
    const appDir = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-cli-e2e-'));
    tempDirs.push(appDir);
    await fs.mkdir(path.join(appDir, '.next/static/chunks'), {
      recursive: true,
    });

    const run = runEncfoldCli(appDir, ['postbuild']);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/no compressible files/);
  });
});
