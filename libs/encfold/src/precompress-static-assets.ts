import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

import { isPrecompressibleFile, PRECOMPRESSED_EXTENSIONS, STATIC_SIDECAR_ORDER } from './constants.js';
import type { CompressionAlgorithm, PrecompressOptions, PrecompressResult } from './types.js';

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

type ZlibWithZstd = typeof zlib & {
  zstdCompress?: (
    buf: Buffer,
    options: { level?: number },
    cb: (err: Error | null, compressed: Buffer) => void,
  ) => void;
};

const zlibMaybe = zlib as ZlibWithZstd;
const zstdCompressAsync = zlibMaybe.zstdCompress ? promisify(zlibMaybe.zstdCompress) : null;

export function isZstdSupported(): boolean {
  return typeof zlibMaybe.zstdCompress === 'function';
}

/**
 * Walk `distDir/static` and write `.br`, `.gz`, and `.zst` sidecars next to compressible assets.
 */
export async function precompressStaticAssets(
  options: PrecompressOptions,
): Promise<PrecompressResult> {
  const staticRoot = path.join(options.distDir, 'static');
  const algorithms = options.algorithms ?? STATIC_SIDECAR_ORDER;
  const threshold = options.threshold ?? 1024;
  const concurrency = Math.max(1, options.concurrency ?? 8);

  const result: PrecompressResult = { files: 0, sidecars: 0, bytesSaved: 0 };

  if (!(await directoryExists(staticRoot))) {
    return result;
  }

  const files = await collectPrecompressibleFiles(staticRoot);
  let index = 0;

  async function worker(): Promise<void> {
    while (index < files.length) {
      const filePath = files[index++];
      let contents: Buffer;
      try {
        contents = await fs.readFile(filePath);
      } catch {
        continue;
      }
      if (contents.length < threshold) {
        continue;
      }

      result.files++;
      for (const algorithm of algorithms) {
        const compressed = await compress(algorithm, contents, options);
        if (compressed === null || compressed.length >= contents.length) {
          continue;
        }
        await fs.writeFile(filePath + PRECOMPRESSED_EXTENSIONS[algorithm], compressed);
        result.sidecars++;
        result.bytesSaved += contents.length - compressed.length;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return result;
}

async function compress(
  algorithm: CompressionAlgorithm,
  contents: Buffer,
  options: PrecompressOptions,
): Promise<Buffer | null> {
  switch (algorithm) {
    case 'gzip':
      return gzipAsync(contents, { level: options.gzipLevel ?? 6 });
    case 'brotli':
      return brotliCompressAsync(contents, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: options.brotliQuality ?? 11,
        },
      });
    case 'zstd':
      if (!zstdCompressAsync) {
        return null;
      }
      return zstdCompressAsync(contents, {
        level: options.zstdLevel ?? 3,
      } as Parameters<NonNullable<typeof zstdCompressAsync>>[1]);
    default:
      return null;
  }
}

async function directoryExists(candidate: string): Promise<boolean> {
  try {
    return (await fs.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function collectPrecompressibleFiles(dir: string): Promise<string[]> {
  const collected: string[] = [];

  async function walk(current: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (entry.isFile() && isPrecompressibleFile(entry.name)) {
        collected.push(entryPath);
      }
    }
  }

  await walk(dir);
  return collected;
}