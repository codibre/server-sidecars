import type { CompressionAlgorithm } from './types.js';

/** Wire `Content-Encoding` token for each algorithm. */
export const CONTENT_ENCODING_NAMES: Record<CompressionAlgorithm, string> = {
  gzip: 'gzip',
  brotli: 'br',
  zstd: 'zstd',
};

/** On-disk sidecar suffix (e.g. `file.js` + `.br`). */
export const PRECOMPRESSED_EXTENSIONS: Record<CompressionAlgorithm, string> = {
  gzip: '.gz',
  brotli: '.br',
  zstd: '.zst',
};

/** Static assets: prefer ratio at build time (brotli first). */
export const STATIC_SIDECAR_ORDER: CompressionAlgorithm[] = [
  'brotli',
  'zstd',
  'gzip',
];

export const DEFAULT_PRECOMPRESS_THRESHOLD_BYTES = 1024;
export const DEFAULT_PRECOMPRESS_CONCURRENCY = 8;
export const DEFAULT_GZIP_LEVEL = 6;
export const DEFAULT_BROTLI_QUALITY = 11;
export const DEFAULT_ZSTD_LEVEL = 3;

const PRECOMPRESSIBLE = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.map',
  '.json',
  '.svg',
  '.txt',
  '.xml',
]);

export function isPrecompressibleFile(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.');
  if (dot === -1) {
    return false;
  }
  const ext = filePath.slice(dot).toLowerCase();
  if (ext === '.gz' || ext === '.br' || ext === '.zst') {
    return false;
  }
  return PRECOMPRESSIBLE.has(ext);
}
