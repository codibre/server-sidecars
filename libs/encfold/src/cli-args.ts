import path from 'node:path';

import type { PrecompressOptions } from './types.js';

export type CliCommand = 'postbuild' | 'precompress' | 'next-start';

export interface CliRunOptions {
  command: CliCommand;
  distDir: string;
  /** Exit with code 1 when no compressible files were found. */
  failOnEmpty: boolean;
  precompress: Omit<PrecompressOptions, 'distDir'>;
  /** (next-start) Next.js app directory; default: cwd. */
  dir?: string;
  /** (next-start) basePath override; default: read from the build output. */
  basePath?: string;
  /** (next-start) port flag; default: $PORT or 3000 (applied at runtime). */
  port?: number;
  /** (next-start) hostname flag; default: $HOSTNAME or 0.0.0.0 (at runtime). */
  hostname?: string;
  /**
   * (next-start) dynamic response compression; default true. `false` when
   * `--no-dynamic-compression` is passed.
   */
  dynamicCompression?: boolean;
}

const HELP = `encfold — precompress static assets to br/zstd/gz sidecars

Usage:
  encfold postbuild [options]     After Next.js \`next build\` (cwd = app root, uses ./.next)
  encfold precompress [options]   Precompress a dist directory (default if flags-only)
  encfold [options]               Same as precompress when --dist-dir is passed
  encfold next-start [options]    Run a Next.js app serving sidecars (drop-in \`next start\`)

Options:
  --dist-dir <path>   Build output containing static/ (default: .next for postbuild, .next for bare flags)
  --threshold <n>     Skip files smaller than n bytes (default: 1024)
  --allow-empty       Do not fail when no files match (postbuild fails by default)
  --no-prune          Keep .br/.zst sidecars even when they are worse than .gz
                      (default: prune them — the runtime serves the first
                      accepted sidecar that exists, so a worse one costs bytes)
  --dir <path>        (next-start) Next.js app directory (default: cwd)
  --base-path <path>  (next-start) Override basePath (default: read from .next build output)
  --port <n>          (next-start) Port (default: $PORT or 3000)
  --hostname <host>   (next-start) Hostname (default: $HOSTNAME or 0.0.0.0)
  --no-dynamic-compression
                      (next-start) Serve dynamic responses uncompressed
  -h, --help          Show this message

Examples:
  next build && encfold postbuild
  encfold postbuild --dist-dir .next
  encfold --dist-dir /var/out/.next
  "start": "encfold next-start"   # package.json script — replaces \`next start\`
`;

export function cliHelpText(): string {
  return HELP.trimEnd();
}

export function parseArgv(argv: string[]): CliRunOptions | 'help' {
  const args = [...argv];
  let command: CliCommand | null = null;

  if (
    args[0] === 'postbuild' ||
    args[0] === 'precompress' ||
    args[0] === 'next-start'
  ) {
    command = args.shift() as CliCommand;
  }

  let distDir: string | undefined;
  let failOnEmpty: boolean | undefined;
  let threshold: number | undefined;
  let pruneWorseThanGzip: boolean | undefined;
  let dir: string | undefined;
  let basePath: string | undefined;
  let port: number | undefined;
  let hostname: string | undefined;
  let dynamicCompression: boolean | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      return 'help';
    }
    if (arg === '--no-dynamic-compression') {
      dynamicCompression = false;
      continue;
    }
    if (arg === '--allow-empty') {
      failOnEmpty = false;
      continue;
    }
    if (arg === '--no-prune') {
      pruneWorseThanGzip = false;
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
    if (arg === '--dir') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --dir');
      }
      dir = next;
      i++;
      continue;
    }
    if (arg === '--base-path' || arg === '--basePath') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --base-path');
      }
      basePath = next;
      i++;
      continue;
    }
    if (arg === '--port') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --port');
      }
      port = Number.parseInt(next, 10);
      if (Number.isNaN(port)) {
        throw new Error('--port must be a number');
      }
      i++;
      continue;
    }
    if (arg === '--hostname') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --hostname');
      }
      hostname = next;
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
      ...(pruneWorseThanGzip !== undefined ? { pruneWorseThanGzip } : {}),
    },
    ...(command === 'next-start'
      ? {
          dir: path.resolve(dir ?? process.cwd()),
          ...(basePath !== undefined ? { basePath } : {}),
          ...(port !== undefined ? { port } : {}),
          ...(hostname !== undefined ? { hostname } : {}),
          ...(dynamicCompression !== undefined ? { dynamicCompression } : {}),
        }
      : {}),
  };
}
