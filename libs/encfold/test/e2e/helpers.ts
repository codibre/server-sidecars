import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'vitest';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));

export const miniNextAppDir = path.join(e2eDir, 'mini-next-app');

export const packageRoot = path.resolve(e2eDir, '../..');

export const encfoldCliPath = path.join(packageRoot, 'dist/cli.js');

export const miniNextBasePath = '/demo-app';

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function runInMiniApp(args: string[], timeoutMs = 300_000): CliRunResult {
  // NOTE: do NOT force NODE_ENV=production here — npm treats it as
  // --omit=dev, which would skip the `encfold` devDependency (the file: link
  // the fixture and its postbuild hook depend on). `next build` sets
  // production mode itself.
  const result = spawnSync('npm', args, {
    cwd: miniNextAppDir,
    encoding: 'utf8',
    env: { ...process.env },
    timeout: timeoutMs,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export interface CliRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Install npm deps in the isolated mini Next app (not the pnpm workspace). */
export async function ensureMiniNextDeps(): Promise<void> {
  // Check the encfold file: link itself, not just node_modules: a previous
  // partial install (e.g. npm omitting devDependencies) can leave node_modules
  // present while `encfold` is missing, which breaks `next build`'s config
  // import and the postbuild hook with a confusing ERR_MODULE_NOT_FOUND.
  const encfoldManifest = path.join(
    miniNextAppDir,
    'node_modules',
    'encfold',
    'package.json',
  );
  if (await pathExists(encfoldManifest)) {
    return;
  }
  const hasLock = await pathExists(
    path.join(miniNextAppDir, 'package-lock.json'),
  );
  const run = runInMiniApp(
    hasLock
      ? ['ci', '--no-fund', '--no-audit']
      : ['install', '--no-fund', '--no-audit'],
    600_000,
  );
  expect(run.status, run.stderr || run.stdout).toBe(0);
}

/**
 * `tsc` emits `dist/cli.js` without the executable bit. npm's bin-linking sets
 * it when the fixture installs, but rebuilding encfold afterwards drops it
 * again — and `ensureMiniNextDeps` skips reinstalling when node_modules
 * already exists. Restore the bit so the fixture's `postbuild` hook can exec
 * the bin (POSIX; Windows uses `.cmd` shims and needs no bit).
 */
async function ensureCliExecutable(): Promise<void> {
  if (process.platform === 'win32') {
    return;
  }
  await fs.chmod(encfoldCliPath, 0o755);
}

/**
 * Run a real `next build` + npm `postbuild` (`encfold postbuild`) in mini-next-app.
 */
export async function buildMiniNextApp(): Promise<void> {
  await ensureMiniNextDeps();
  await ensureCliExecutable();
  await fs.rm(path.join(miniNextAppDir, '.next'), {
    recursive: true,
    force: true,
  });
  const run = runInMiniApp(['run', 'build'], 600_000);
  expect(run.status, run.stderr || run.stdout).toBe(0);
}

export async function pickLargestStaticChunk(
  appDir: string,
): Promise<{ relFromStatic: string; absolutePath: string }> {
  const chunksDir = path.join(appDir, '.next/static/chunks');
  const names = await fs.readdir(chunksDir);
  let bestName: string | undefined;
  let bestSize = 0;
  for (const name of names) {
    if (!name.endsWith('.js') || name.endsWith('.js.map')) {
      continue;
    }
    const stat = await fs.stat(path.join(chunksDir, name));
    if (stat.size > bestSize) {
      bestSize = stat.size;
      bestName = name;
    }
  }
  if (!bestName) {
    throw new Error(`No .js chunks under ${chunksDir}`);
  }
  return {
    relFromStatic: `chunks/${bestName}`,
    absolutePath: path.join(chunksDir, bestName),
  };
}

export function runEncfoldCli(cwd: string, args: string[]): CliRunResult {
  const result = spawnSync(process.execPath, [encfoldCliPath, ...args], {
    cwd,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function expectEncfoldPostbuildOk(
  cwd: string,
  extraArgs: string[] = [],
): void {
  const run = runEncfoldCli(cwd, [
    'postbuild',
    '--threshold',
    '0',
    ...extraArgs,
  ]);
  expect(run.status, run.stderr || run.stdout).toBe(0);
  expect(run.stdout).toMatch(/encfold: \d+ files →/);
}
