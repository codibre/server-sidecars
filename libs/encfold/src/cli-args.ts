import path from 'node:path';

import type { PrecompressOptions } from './types.js';

export type CliCommand = 'postbuild' | 'precompress';

export interface CliRunOptions {
  command: CliCommand;
  distDir: string;
  /** Exit with code 1 when no compressible files were found. */
  failOnEmpty: boolean;
  precompress: Omit<PrecompressOptions, 'distDir'>;
}

const HELP = `encfold — precompress static assets to br/zstd/gz sidecars

Usage:
  encfold postbuild [options]     After Next.js \`next build\` (cwd = app root, uses ./.next)
  encfold precompress [options]   Precompress a dist directory (default if flags-only)
  encfold [options]               Same as precompress when --dist-dir is passed

Options:
  --dist-dir <path>   Build output containing static/ (default: .next for postbuild, .next for bare flags)
  --threshold <n>     Skip files smaller than n bytes (default: 1024)
  --allow-empty       Do not fail when no files match (postbuild fails by default)
  -h, --help          Show this message

Examples:
  next build && encfold postbuild
  encfold postbuild --dist-dir .next
  encfold --dist-dir /var/out/.next
`;

export function cliHelpText(): string {
  return HELP.trimEnd();
}

export function parseArgv(argv: string[]): CliRunOptions | 'help' {
  const args = [...argv];
  let command: CliCommand | null = null;

  if (args[0] === 'postbuild' || args[0] === 'precompress') {
    command = args.shift() as CliCommand;
  }

  let distDir: string | undefined;
  let failOnEmpty: boolean | undefined;
  let threshold: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      return 'help';
    }
    if (arg === '--allow-empty') {
      failOnEmpty = false;
      continue;
    }
    if (arg === '--dist-dir' || arg === '--distDir') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --dist-dir');
      }
      distDir = next;
      i++;
      continue;
    }
    if (arg === '--threshold') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --threshold');
      }
      threshold = Number.parseInt(next, 10);
      if (Number.isNaN(threshold)) {
        throw new Error('--threshold must be a number');
      }
      i++;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    throw new Error(`Unexpected argument: ${arg}`);
  }

  if (command === null) {
    command = 'precompress';
  }

  const resolvedDist =
    distDir !== undefined
      ? path.resolve(distDir)
      : path.resolve(process.cwd(), '.next');

  const resolvedFailOnEmpty =
    failOnEmpty !== undefined ? failOnEmpty : command === 'postbuild';

  return {
    command,
    distDir: resolvedDist,
    failOnEmpty: resolvedFailOnEmpty,
    precompress: {
      ...(threshold !== undefined ? { threshold } : {}),
    },
  };
}
