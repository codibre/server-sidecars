import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';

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

function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

/**
 * Deterministic high-entropy bytes (sha256 counter chain — incompressible
 * by construction, stable across runs).
 */
function highEntropyBuffer(len: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  let counter = 0;
  while (total < len) {
    const digest = crypto
      .createHash('sha256')
      .update(`encfold-prune-fixture-${counter++}`)
      .digest();
    chunks.push(digest);
    total += digest.length;
  }
  return Buffer.concat(chunks).subarray(0, len);
}

function chunkPath(distDir: string): string {
  return path.join(distDir, 'static', 'chunks', 'app.js');
}

describe('precompressStaticAssets — zstd compression level (issue #6)', () => {
  it('passes zstdLevel through params — the only option Node zstd honors', async () => {
    // Node's one-shot zstd API ignores a top-level `{ level }` and silently
    // compresses at the built-in default. Output-byte pins are NOT portable
    // across Node/zstd builds (small-input frames converge — CI runs Node 26,
    // where levels 3 and 22 emit identical bytes), so pin the options the
    // compressor actually receives: spy on zlib.zstdCompress through the CJS
    // exports object BEFORE the module under test re-captures it.
    const nodeRequire = createRequire(import.meta.url);
    const zlibExports = nodeRequire('node:zlib');
    const realZstdCompress = zlibExports.zstdCompress;
    const calls: Array<Record<string, unknown>> = [];
    zlibExports.zstdCompress = (...args: unknown[]) => {
      calls.push((args[1] ?? {}) as Record<string, unknown>);
      return (realZstdCompress as (...a: unknown[]) => void)(...args);
    };
    try {
      vi.resetModules();
      const { precompressStaticAssets: run } =
        await import('../../src/precompress-static-assets.js');
      const distDir = await makeFixture();
      await run({
        distDir,
        algorithms: ['zstd'],
        threshold: 1,
        zstdLevel: 22,
      });

      expect(calls.length).toBe(1);
      const options = calls[0] ?? {};
      // The bug: `{ level: 22 }` — a key Node's one-shot API drops.
      expect(options).not.toHaveProperty('level');
      expect(options.params).toMatchObject({
        [zlib.constants.ZSTD_c_compressionLevel]: 22,
      });

      // Integrity: the sidecar is real zstd output of the original bytes.
      const base = chunkPath(distDir);
      const original = await fs.readFile(base);
      const sidecar = await fs.readFile(`${base}.zst`);
      expect(zlib.zstdDecompressSync(sidecar).equals(original)).toBe(true);
    } finally {
      zlibExports.zstdCompress = realZstdCompress;
      vi.resetModules();
    }
  });
});

describe('precompressStaticAssets — gzip-baseline pruning (issue #6)', () => {
  it('prunes brotli that is worse than gzip by default', async () => {
    // On the repetitive fixture, brotli q0 (~98 B) loses to gzip (~67 B)
    // while zstd (~35 B) wins — so exactly .br must be pruned.
    const distDir = await makeFixture();
    const result = await precompressStaticAssets({
      distDir,
      threshold: 1,
      brotliQuality: 0,
    });

    expect(await exists(`${chunkPath(distDir)}.br`)).toBe(false);
    expect(await exists(`${chunkPath(distDir)}.gz`)).toBe(true);
    expect(await exists(`${chunkPath(distDir)}.zst`)).toBe(true);
    expect(result.files).toBe(1);
    expect(result.sidecars).toBe(2);
  });

  it('pruneWorseThanGzip: false keeps every sidecar that beats raw', async () => {
    const distDir = await makeFixture();
    const result = await precompressStaticAssets({
      distDir,
      threshold: 1,
      brotliQuality: 0,
      pruneWorseThanGzip: false,
    });

    expect(await exists(`${chunkPath(distDir)}.br`)).toBe(true);
    expect(await exists(`${chunkPath(distDir)}.gz`)).toBe(true);
    expect(await exists(`${chunkPath(distDir)}.zst`)).toBe(true);
    expect(result.sidecars).toBe(3);
  });

  it('compares against the flat file when gzip is not in algorithms', async () => {
    // No gzip baseline: even a bad brotli run is written when it beats raw.
    const distDir = await makeFixture();
    const result = await precompressStaticAssets({
      distDir,
      algorithms: ['brotli'],
      threshold: 1,
      brotliQuality: 0,
    });

    expect(await exists(`${chunkPath(distDir)}.br`)).toBe(true);
    expect(await exists(`${chunkPath(distDir)}.gz`)).toBe(false);
    expect(result.sidecars).toBe(1);
  });

  it('writes nothing for incompressible input (pruning inert)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-'));
    tempDirs.push(root);
    const staticDir = path.join(root, 'static', 'chunks');
    await fs.mkdir(staticDir, { recursive: true });
    const file = path.join(staticDir, 'random.js');
    await fs.writeFile(file, highEntropyBuffer(65536));

    const result = await precompressStaticAssets({
      distDir: root,
      threshold: 1,
    });

    // Every algorithm expands high-entropy input: no sidecar beats the flat
    // file, so none is written and the prune rule never engages.
    expect(result.files).toBe(1);
    expect(result.sidecars).toBe(0);
    expect(await exists(`${file}.br`)).toBe(false);
    expect(await exists(`${file}.gz`)).toBe(false);
    expect(await exists(`${file}.zst`)).toBe(false);
  });
});
