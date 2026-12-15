import path from 'node:path';

export interface NextEncfoldPathsOptions {
  /** App / package root (directory that contains `.next` after `next build`). */
  appDir: string;
  /** Next `basePath` without trailing slash (e.g. `gestor` or `/gestor`). */
  basePath?: string;
}

export interface NextEncfoldPaths {
  distDir: string;
  staticRoot: string;
  staticUrlPrefix: string;
}

function normalizeBasePath(basePath: string | undefined): string {
  if (!basePath) {
    return '';
  }
  const trimmed = basePath.replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

/** Resolve filesystem and URL paths for Next.js `/_next/static` (with optional `basePath`). */
export function resolveNextEncfoldPaths(
  options: NextEncfoldPathsOptions,
): NextEncfoldPaths {
  const appDir = path.resolve(options.appDir);
  const base = normalizeBasePath(options.basePath);
  const staticRoot = path.join(appDir, '.next', 'static');
  const staticUrlPrefix = `${base}/_next/static`.replace(/\/{2,}/g, '/');

  return {
    distDir: path.join(appDir, '.next'),
    staticRoot,
    staticUrlPrefix,
  };
}
