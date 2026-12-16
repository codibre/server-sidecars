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

/**
 * Dynamic responses: prefer the lightest per-request CPU among the encodings
 * browsers actually send (zstd is supported by Chrome/Edge 123+, Firefox 126+,
 * Safari 26.3+). Unlike the static order — where serving any pre-built sidecar
 * is zero-cost, so client preference wins — dynamic compression pays CPU per
 * response, so the server picks by this order among client-accepted encodings.
 */
export const DYNAMIC_COMPRESSION_ORDER: CompressionAlgorithm[] = [
  'zstd',
  'brotli',
  'gzip',
];

export const DEFAULT_PRECOMPRESS_THRESHOLD_BYTES = 1024;
export const DEFAULT_PRECOMPRESS_CONCURRENCY = 8;
export const DEFAULT_GZIP_LEVEL = 6;
export const DEFAULT_BROTLI_QUALITY = 11;
export const DEFAULT_ZSTD_LEVEL = 3;

/**
 * Per-request tuning — deliberately lighter than the build-side constants
 * above (which favor ratio at a one-time cost). Brotli quality 4 follows
 * @fastify/compress and Cloudflare's "this is brotli from origin" testing
 * (quality 11 has a heavy per-request performance impact); gzip/zstd levels
 * are already cheap at request time.
 */
export const DEFAULT_DYNAMIC_THRESHOLD_BYTES = 1024;
export const DEFAULT_DYNAMIC_GZIP_LEVEL = 6;
export const DEFAULT_DYNAMIC_BROTLI_QUALITY = 4;
export const DEFAULT_DYNAMIC_ZSTD_LEVEL = 3;

/**
 * Hard cap on buffered response bytes. Responses above the cap degrade to raw
 * passthrough (headers commit uncompressed, remainder streams straight
 * through) so memory stays bounded regardless of what the app generates.
 */
const BYTES_PER_KIB = 1024;
export const DEFAULT_DYNAMIC_MAX_BUFFERED_BYTES =
  2 * BYTES_PER_KIB * BYTES_PER_KIB;

/**
 * Content-type allowlist for dynamic compression (base types, lowercased,
 * without parameters). Matched exactly, plus any subtype ending with a
 * {@link DYNAMIC_COMPRESSIBLE_CONTENT_TYPE_SUFFIXES} suffix.
 *
 * Deliberately excludes: `text/event-stream` and `application/x-ndjson`
 * (never-ending streams — buffering them would hang the response), binary and
 * download types (`octet-stream`, images except svg, fonts, wasm — already
 * compressed or not worth buffering), and RSC flight payloads
 * (`text/x-component` — those stream for TTFB; buffering would regress them
 * until the streaming mode lands).
 */
export const DYNAMIC_COMPRESSIBLE_CONTENT_TYPES: readonly string[] = [
  'text/html',
  'text/css',
  'text/plain',
  'text/javascript',
  'application/javascript',
  'application/json',
  'application/xml',
  'text/xml',
  'application/xhtml+xml',
  'image/svg+xml',
];

export const DYNAMIC_COMPRESSIBLE_CONTENT_TYPE_SUFFIXES: readonly string[] = [
  '+json',
  '+xml',
];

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
