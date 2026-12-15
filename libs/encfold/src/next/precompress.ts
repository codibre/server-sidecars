import { precompressStaticAssets } from '../precompress-static-assets.js';
import type { PrecompressOptions, PrecompressResult } from '../types.js';
import {
  resolveNextEncfoldPaths,
  type NextEncfoldPathsOptions,
} from './paths.js';

export type PrecompressNextStaticOptions = NextEncfoldPathsOptions &
  Omit<PrecompressOptions, 'distDir'>;

/** Run `precompressStaticAssets` for a Next.js app output (`.next/static`). */
export async function precompressNextStaticAssets(
  options: PrecompressNextStaticOptions,
): Promise<PrecompressResult> {
  const { distDir } = resolveNextEncfoldPaths(options);
  const { appDir: _appDir, basePath: _basePath, ...rest } = options;
  return await precompressStaticAssets({
    ...rest,
    distDir,
  });
}
