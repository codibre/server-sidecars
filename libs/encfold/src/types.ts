export type CompressionAlgorithm = 'gzip' | 'brotli' | 'zstd';

export interface PrecompressOptions {
  /** Build output directory that contains a `static/` folder (e.g. `.next` for Next.js). */
  distDir: string;
  /** Algorithms to emit sidecars for (static preference: brotli → zstd → gzip). */
  algorithms?: CompressionAlgorithm[];
  /** Skip files smaller than this many bytes (default 1024). */
  threshold?: number;
  gzipLevel?: number;
  brotliQuality?: number;
  zstdLevel?: number;
  concurrency?: number;
}

export interface PrecompressResult {
  files: number;
  sidecars: number;
  bytesSaved: number;
}
