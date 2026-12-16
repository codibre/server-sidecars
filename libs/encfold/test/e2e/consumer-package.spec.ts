import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { packageRoot } from './helpers.js';

/**
 * Consumer-condition e2e: installs the PACKED artifact (what `npm publish`
 * ships, honoring the `files` field) into a fresh project with NO fastify
 * peers present, then exercises the public surface a registry consumer
 * actually touches: subpath imports, the `withEncfold` next.config helper,
 * and the installed `encfold` bin.
 *
 * Regression pin: `encfold/next` must stay free of Fastify dependencies —
 * the Fastify wirer lives behind `encfold/next/fastify`. Before the split,
 * `import { withEncfold } from 'encfold/next' crashed `next build` with
 * ERR_MODULE_NOT_FOUND ('fastify-plugin') for Next-only consumers.
 */
describe('e2e: published package (npm pack → install → wire)', () => {
  let tmpRoot: string;
  let consumerDir: string;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-consumer-'));
    consumerDir = path.join(tmpRoot, 'consumer');
    await fs.mkdir(consumerDir, { recursive: true });

    const pack = spawnSync('npm', ['pack', '--pack-destination', tmpRoot], {
      cwd: packageRoot,
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(pack.status, pack.stderr || pack.stdout).toBe(0);
    const tarballs = (await fs.readdir(tmpRoot)).filter((f) =>
      f.endsWith('.tgz'),
    );
    expect(tarballs).toHaveLength(1);

    await fs.writeFile(
      path.join(consumerDir, 'package.json'),
      `${JSON.stringify(
        { name: 'encfold-consumer-e2e', private: true, type: 'module' },
        null,
        2,
      )}\n`,
    );
    const install = spawnSync(
      'npm',
      [
        'install',
        path.join(tmpRoot, tarballs[0]),
        '--no-fund',
        '--no-audit',
        '--loglevel=error',
      ],
      { cwd: consumerDir, encoding: 'utf8', timeout: 300_000 },
    );
    expect(install.status, install.stderr || install.stdout).toBe(0);
  }, 480_000);

  afterAll(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  function runNode(script: string) {
    return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: consumerDir,
      encoding: 'utf8',
      timeout: 60_000,
    });
  }

  it('ships every file the exports map points at', async () => {
    const pkgDir = path.join(consumerDir, 'node_modules', 'encfold');
    const pkg = JSON.parse(
      await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'),
    ) as { exports: Record<string, { import: string; types: string }> };
    for (const entry of Object.values(pkg.exports)) {
      await fs.access(path.join(pkgDir, entry.import));
      await fs.access(path.join(pkgDir, entry.types));
    }
  });

  it('installs with no fastify peers present (precondition)', async () => {
    const nodeModules = path.join(consumerDir, 'node_modules');
    for (const peer of ['fastify', 'fastify-plugin']) {
      const installed = await fs.stat(path.join(nodeModules, peer)).then(
        () => true,
        () => false,
      );
      expect(installed, `${peer} must not be installed`).toBe(false);
    }
  });

  it('main and next subpaths import without fastify (regression: barrel stays peer-free)', () => {
    const run = runNode(`
      import {
        createBufferedCompressionHandler,
        createStaticSidecarHandler,
        precompressStaticAssets,
      } from 'encfold';
      import {
        ENCFOLD_POSTBUILD_COMMAND,
        withEncfold,
      } from 'encfold/next';
      if (typeof precompressStaticAssets !== 'function') {
        throw new Error('missing main export');
      }
      if (typeof createStaticSidecarHandler !== 'function') {
        throw new Error('missing sidecar handler export');
      }
      if (typeof createBufferedCompressionHandler !== 'function') {
        throw new Error('missing dynamic compression handler export');
      }
      const config = withEncfold({ basePath: '/x' });
      if (config.compress !== false || config.basePath !== '/x') {
        throw new Error('withEncfold mismatch: ' + JSON.stringify(config));
      }
      if (ENCFOLD_POSTBUILD_COMMAND !== 'encfold postbuild') {
        throw new Error('unexpected command constant');
      }
      console.log('IMPORTS-OK');
    `);
    expect(run.status, run.stderr || run.stdout).toBe(0);
    expect(run.stdout).toContain('IMPORTS-OK');
  });

  it('ships the Fastify wirer behind encfold/next/fastify', async () => {
    await fs.access(
      path.join(
        consumerDir,
        'node_modules',
        'encfold',
        'dist',
        'next',
        'fastify.js',
      ),
    );
    await fs.access(
      path.join(
        consumerDir,
        'node_modules',
        'encfold',
        'dist',
        'next',
        'fastify.d.ts',
      ),
    );
  });

  it('installed bin precompresses a real .next tree', async () => {
    const chunksDir = path.join(consumerDir, '.next', 'static', 'chunks');
    await fs.mkdir(chunksDir, { recursive: true });
    const chunk = path.join(chunksDir, 'app.js');
    await fs.writeFile(chunk, 'console.log("consumer-e2e");'.repeat(500));

    const run = spawnSync(
      path.join(consumerDir, 'node_modules', '.bin', 'encfold'),
      ['postbuild', '--threshold', '0'],
      { cwd: consumerDir, encoding: 'utf8', timeout: 60_000 },
    );
    expect(run.status, run.stderr || run.stdout).toBe(0);
    expect(run.stdout).toMatch(
      /encfold: 1 files → 3 sidecars \(\d+ bytes saved\)/,
    );
    for (const ext of ['.br', '.gz', '.zst']) {
      await fs.access(chunk + ext);
    }
  });
});
