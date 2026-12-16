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
  /**
   * Prune brotli/zstd sidecars that are not smaller than the gzip sidecar
   * (default **true**). The runtime negotiates by sidecar existence, so a
   * `.br`/`.zst` worse than `.gz` would increase bytes on the wire for
   * clients that prefer it. Gzip remains the baseline: written whenever it
   * beats the flat file. When no gzip sidecar exists (gzip ≥ raw, or gzip
   * not in `algorithms`), other algorithms compare against the flat file
   * only. Set false (CLI: `--no-prune`) to emit every algorithm that beats
   * the raw file.
   */
  pruneWorseThanGzip?: boolean;
}

export interface PrecompressResult {
  files: number;
  sidecars: number;
  bytesSaved: number;
}
