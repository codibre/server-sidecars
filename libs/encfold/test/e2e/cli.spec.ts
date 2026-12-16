import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { expectEncfoldPostbuildOk, runEncfoldCli } from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/** Temp app root with an empty `.next/static/chunks` tree (Next-like layout). */
async function makeAppDir(): Promise<string> {
  const appDir = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-cli-e2e-'));
  tempDirs.push(appDir);
  await fs.mkdir(path.join(appDir, '.next', 'static', 'chunks'), {
    recursive: true,
  });
  return appDir;
}

async function writeChunk(
  appDir: string,
  name: string,
  content: string,
): Promise<string> {
  const file = path.join(appDir, '.next', 'static', 'chunks', name);
  await fs.writeFile(file, content);
  return file;
}

/** Repetitive JS payload that compresses well (mimics a bundled Next chunk). */
function chunkSource(marker: string, repeat = 400): string {
  return `console.log("${marker}");`.repeat(repeat);
}

async function sidecarExists(file: string, ext: string): Promise<boolean> {
  try {
    await fs.access(file + ext);
    return true;
  } catch {
    return false;
  }
}

describe('e2e: encfold CLI', () => {
  it('prints help', () => {
    const run = runEncfoldCli(process.cwd(), ['--help']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('encfold postbuild');
    expect(run.stdout).toContain('--no-prune');
  });

  it('exits 1 when .next/static has no compressible files (Next postbuild contract)', async () => {
    const appDir = await makeAppDir();

    const run = runEncfoldCli(appDir, ['postbuild']);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/no compressible files/);
  });

  describe('postbuild', () => {
    it('compresses a realistic .next/static tree and reports a summary', async () => {
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'main.js', chunkSource('main'));

      expectEncfoldPostbuildOk(appDir);

      for (const ext of ['.br', '.gz', '.zst']) {
        expect(await sidecarExists(chunk, ext), ext).toBe(true);
        const [original, sidecar] = await Promise.all([
          fs.stat(chunk),
          fs.stat(chunk + ext),
        ]);
        expect(sidecar.size).toBeLessThan(original.size);
      }
    });

    it('writes sidecars that decompress byte-identical to the original', async () => {
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'main.js', chunkSource('main'));

      const run = runEncfoldCli(appDir, ['postbuild', '--threshold', '0']);
      expect(run.status, run.stderr || run.stdout).toBe(0);

      const original = await fs.readFile(chunk);
      const br = zlib.brotliDecompressSync(await fs.readFile(chunk + '.br'));
      const gz = zlib.gunzipSync(await fs.readFile(chunk + '.gz'));
      const zst = zlib.zstdDecompressSync(await fs.readFile(chunk + '.zst'));
      expect(br.equals(original)).toBe(true);
      expect(gz.equals(original)).toBe(true);
      expect(zst.equals(original)).toBe(true);
    });

    it('--allow-empty exits 0 on an empty static tree', async () => {
      const appDir = await makeAppDir();

      const run = runEncfoldCli(appDir, ['postbuild', '--allow-empty']);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(run.stdout).toMatch(/encfold: 0 files → 0 sidecars/);
    });

    it('--threshold skips files below the cutoff', async () => {
      const appDir = await makeAppDir();
      const big = await writeChunk(appDir, 'big.js', chunkSource('big'));
      const small = await writeChunk(appDir, 'small.js', 'var y = 2;');

      const run = runEncfoldCli(appDir, ['postbuild', '--threshold', '512']);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(run.stdout).toMatch(/encfold: 1 files →/);

      expect(await sidecarExists(big, '.br')).toBe(true);
      expect(await sidecarExists(small, '.br')).toBe(false);
    });

    it('is idempotent: a second run leaves sidecars byte-identical', async () => {
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'main.js', chunkSource('main'));

      const first = runEncfoldCli(appDir, ['postbuild', '--threshold', '0']);
      expect(first.status, first.stderr || first.stdout).toBe(0);
      const before = await fs.readFile(chunk + '.br');

      const second = runEncfoldCli(appDir, ['postbuild', '--threshold', '0']);
      expect(second.status, second.stderr || second.stdout).toBe(0);
      // sidecar extensions are never treated as inputs
      expect(second.stdout).toMatch(/encfold: 1 files →/);
      expect((await fs.readFile(chunk + '.br')).equals(before)).toBe(true);
    });

    it('--no-prune keeps sidecars the default prune rule would drop', async () => {
      // The default (pruning) already keeps every sidecar that beats the
      // gzip baseline; --no-prune is the opt-out that restores the old
      // "emit everything that beats raw" behavior. Behavioral proof of the
      // prune rule itself lives in the unit specs (crafted brotli-q0
      // fixture) and the real-Next e2e (prune invariant + serving matrix).
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'main.js', chunkSource('main'));

      const run = runEncfoldCli(appDir, ['postbuild', '--no-prune']);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(run.stdout).toMatch(/encfold: 1 files →/);
      for (const ext of ['.br', '.gz', '.zst']) {
        expect(await sidecarExists(chunk, ext), ext).toBe(true);
      }

      // The flag also parses on the precompress command.
      const run2 = runEncfoldCli(appDir, [
        'precompress',
        '--dist-dir',
        path.join(appDir, '.next'),
        '--no-prune',
      ]);
      expect(run2.status, run2.stderr || run2.stdout).toBe(0);
    });
  });

  describe('precompress', () => {
    it('--dist-dir compresses an arbitrary output tree', async () => {
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'app.js', chunkSource('app'));

      const run = runEncfoldCli(appDir, [
        'precompress',
        '--dist-dir',
        path.join(appDir, '.next'),
      ]);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(run.stdout).toMatch(/encfold: 1 files →/);
      expect(await sidecarExists(chunk, '.gz')).toBe(true);
    });

    it('bare --dist-dir behaves like precompress (no command word)', async () => {
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'app.js', chunkSource('app'));

      const run = runEncfoldCli(appDir, [
        '--dist-dir',
        path.join(appDir, '.next'),
      ]);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(await sidecarExists(chunk, '.br')).toBe(true);
    });

    it('accepts the --distDir camelCase alias', async () => {
      const appDir = await makeAppDir();
      const chunk = await writeChunk(appDir, 'app.js', chunkSource('app'));

      const run = runEncfoldCli(appDir, [
        'precompress',
        '--distDir',
        path.join(appDir, '.next'),
      ]);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(await sidecarExists(chunk, '.br')).toBe(true);
    });

    it('exits 0 on an empty tree (failOnEmpty is postbuild-only)', async () => {
      const appDir = await makeAppDir();

      const run = runEncfoldCli(appDir, [
        'precompress',
        '--dist-dir',
        path.join(appDir, '.next'),
      ]);
      expect(run.status, run.stderr || run.stdout).toBe(0);
      expect(run.stdout).toMatch(/encfold: 0 files →/);
    });
  });

  describe('argument errors', () => {
    const errorCases = [
      {
        name: 'unknown option',
        args: ['postbuild', '--nope'],
        stderr: /Unknown option: --nope/,
      },
      {
        name: 'missing flag value',
        args: ['postbuild', '--dist-dir'],
        stderr: /Missing value for --dist-dir/,
      },
      {
        name: 'non-numeric threshold',
        args: ['postbuild', '--threshold', 'abc'],
        stderr: /--threshold must be a number/,
      },
      {
        name: 'unexpected argument',
        args: ['postbuild', 'stray'],
        stderr: /Unexpected argument: stray/,
      },
    ];

    it.each(errorCases)('exits 1 and explains: $name', ({ args, stderr }) => {
      const run = runEncfoldCli(process.cwd(), args);
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(stderr);
      expect(run.stderr).toMatch(/Run encfold --help for usage/);
    });
  });
});
