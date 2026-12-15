import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'vitest';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

export const encfoldCliPath = path.join(packageRoot, 'dist/cli.js');

/** Compressible payload (evaluated at test runtime). */
export const sampleChunkSource = `/* encfold e2e */\nexport const sample = ${JSON.stringify(
  'encfold-e2e-' + 'console.log(1);'.repeat(80) + 'x'.repeat(2048),
)};\n`;

export async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.next') {
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(from, to);
    } else {
      await fs.copyFile(from, to);
    }
  }
}

export interface CliRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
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
