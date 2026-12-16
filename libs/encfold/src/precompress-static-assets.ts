import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

import {
  DEFAULT_BROTLI_QUALITY,
  DEFAULT_GZIP_LEVEL,
  DEFAULT_PRECOMPRESS_CONCURRENCY,
  DEFAULT_PRECOMPRESS_THRESHOLD_BYTES,
  DEFAULT_ZSTD_LEVEL,
  isPrecompressibleFile,
  PRECOMPRESSED_EXTENSIONS,
  STATIC_SIDECAR_ORDER,
} from './constants.js';
import type {
  CompressionAlgorithm,
  PrecompressOptions,
  PrecompressResult,
} from './types.js';

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

type ZlibWithZstd = typeof zlib & {
  zstdCompress?: (
    buf: Buffer,
    options: { params?: Record<number, number> },
    cb: (err: Error | null, compressed: Buffer) => void,
  ) => void;
};

type ZstdCompressAsync = (
  buf: Buffer,
  options: { params?: Record<number, number> },
) => Promise<Buffer>;

const zlibMaybe = zlib as ZlibWithZstd;
// No cast needed: Node's ZstdOptions natively carries `params`, so the
// promisified signature is already assignable to ZstdCompressAsync.
const zstdCompressAsync: ZstdCompressAsync | null = zlibMaybe.zstdCompress
  ? promisify(zlibMaybe.zstdCompress)
  : null;

export function isZstdSupported(): boolean {
  return typeof zlibMaybe.zstdCompress === 'function';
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

async function compress(
  algorithm: CompressionAlgorithm,
  contents: Buffer,
  options: PrecompressOptions,
): Promise<Buffer | null> {
  switch (algorithm) {
    case 'gzip':
      return await gzipAsync(contents, {
        level: options.gzipLevel ?? DEFAULT_GZIP_LEVEL,
      });
    case 'brotli':
      return await brotliCompressAsync(contents, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]:
            options.brotliQuality ?? DEFAULT_BROTLI_QUALITY,
        },
      });
    case 'zstd':
      if (!zstdCompressAsync) {
        return null;
      }
      // Node's one-shot zstd API ignores a top-level `{ level }` (it silently
      // compresses at the built-in default); the compression level must go
      // through `params` + ZSTD_c_compressionLevel, the documented API —
      // same pattern as the brotli quality above.
      return await zstdCompressAsync(contents, {
        params: {
          [zlib.constants.ZSTD_c_compressionLevel]:
            options.zstdLevel ?? DEFAULT_ZSTD_LEVEL,
        },
      });
    default:
      return null;
  }
}

/**
 * Walk `distDir/static` and write `.br`, `.gz`, and `.zst` sidecars next to compressible assets.
 *
 * By default (`pruneWorseThanGzip: true`) brotli/zstd sidecars are only
 * written when they are **smaller than the gzip sidecar**: the runtime picks
 * a sidecar by Accept-Encoding existence, so a `.br`/`.zst` that is worse
 * than `.gz` would increase bytes on the wire for clients that prefer it.
 * Gzip stays the baseline — written whenever it beats the flat file. When no
 * gzip sidecar exists (gzip ≥ raw, or gzip not in `algorithms`), the other
 * algorithms compare against the flat file only (pre-pruning behavior).
 */
export async function precompressStaticAssets(
  options: PrecompressOptions,
): Promise<PrecompressResult> {
  const staticRoot = path.join(options.distDir, 'static');
  const algorithms = options.algorithms ?? STATIC_SIDECAR_ORDER;
  const threshold = options.threshold ?? DEFAULT_PRECOMPRESS_THRESHOLD_BYTES;
  const prune = options.pruneWorseThanGzip ?? true;
  const concurrency = Math.max(
    1,
    options.concurrency ?? DEFAULT_PRECOMPRESS_CONCURRENCY,
  );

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
      // Compute every sidecar up front: the prune rule needs the gzip
      // baseline before it can decide whether brotli/zstd are worth writing.
      const compressedByAlgorithm = new Map<CompressionAlgorithm, Buffer>();
      for (const algorithm of algorithms) {
        const compressed = await compress(algorithm, contents, options);
        if (compressed !== null) {
          compressedByAlgorithm.set(algorithm, compressed);
        }
      }
      const gzipSidecar = compressedByAlgorithm.get('gzip');
      const gzipBaseline =
        gzipSidecar !== undefined && gzipSidecar.length < contents.length
          ? gzipSidecar.length
          : undefined;
      for (const algorithm of algorithms) {
        const compressed = compressedByAlgorithm.get(algorithm);
        if (compressed === undefined || compressed.length >= contents.length) {
          continue;
        }
        if (
          prune &&
          algorithm !== 'gzip' &&
          gzipBaseline !== undefined &&
          compressed.length >= gzipBaseline
        ) {
          // Worse than (or equal to) the gzip baseline: skip it so no
          // client-preferred encoding costs more bytes than the fallback.
          continue;
        }
        await fs.writeFile(
          filePath + PRECOMPRESSED_EXTENSIONS[algorithm],
          compressed,
        );
        result.sidecars++;
        result.bytesSaved += contents.length - compressed.length;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return result;
}
