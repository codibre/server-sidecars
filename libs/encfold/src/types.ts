export type CompressionAlgorithm = 'gzip' | 'brotli' | 'zstd';

export interface PrecompressOptions {
  /** Absolute or relative path to the `.next` output directory. */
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