import fs from 'node:fs';
import path from 'node:path';

import {
  getContentEncodingHeader,
  pickPrecompressedVariant,
} from './accept-encoding.js';
import { PRECOMPRESSED_EXTENSIONS, STATIC_SIDECAR_ORDER } from './constants.js';
import type { CompressionAlgorithm } from './types.js';

export interface SidecarResolverOptions {
  /** Absolute path to the directory that contains compressible static files on disk. */
  staticRoot: string;
  /** URL prefix for those assets (e.g. `/assets` or `/my-app/_next/static`). */
  staticUrlPrefix: string;
  /** Sidecar preference for `*`/equal-q tie-breaks (default: brotli → zstd → gzip). */
  algorithms?: CompressionAlgorithm[];
}

/**
 * Outcome of resolving a request path: either serve this file (original or
 * sidecar, with response headers) or pass the request through to whatever
 * normally handles it (framework router, proxy, 404).
 */
export type SidecarResolution =
  | { kind: 'passthrough' }
  | { kind: 'file'; filePath: string; headers: Record<string, string> };

export interface SidecarResolver {
  /**
   * @param urlPath Request path with the query string already stripped.
   * @param acceptEncoding `Accept-Encoding` header value (joined if array).
   */
  resolve(
    urlPath: string,
    acceptEncoding: string | undefined,
  ): SidecarResolution;
}

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.txt':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Framework-agnostic resolution of static requests against pre-compressed
 * sidecars: prefix matching, traversal guard, existence checks, Accept-Encoding
 * negotiation (q-values, `*`, client/server order) and response headers.
 *
 * Shared by the Fastify plugin and the plain `node:http` handler so every
 * wiring negotiates identically.
 */
export function createSidecarResolver(
  options: SidecarResolverOptions,
): SidecarResolver {
  const staticUrlPrefix = options.staticUrlPrefix.endsWith('/')
    ? options.staticUrlPrefix.slice(0, -1)
    : options.staticUrlPrefix;
  const staticRoot = path.resolve(options.staticRoot);
  const algorithms = options.algorithms ?? STATIC_SIDECAR_ORDER;
  const sidecarCache = new Map<string, boolean>();

  function sidecarExists(filePath: string): boolean {
    let exists = sidecarCache.get(filePath);
    if (exists === undefined) {
      exists = fs.existsSync(filePath);
      sidecarCache.set(filePath, exists);
    }
    return exists;
  }

  return {
    resolve(urlPath, acceptEncoding): SidecarResolution {
      if (!urlPath.startsWith(staticUrlPrefix)) {
        return { kind: 'passthrough' };
      }

      const relativePath = urlPath
        .slice(staticUrlPrefix.length)
        .replace(/^\/+/, '');
      if (!relativePath || relativePath.includes('..')) {
        return { kind: 'passthrough' };
      }

      const absoluteOriginal = path.join(staticRoot, relativePath);
      if (
        !fs.existsSync(absoluteOriginal) ||
        !fs.statSync(absoluteOriginal).isFile()
      ) {
        return { kind: 'passthrough' };
      }

      const variant = pickPrecompressedVariant(
        acceptEncoding,
        absoluteOriginal,
        sidecarExists,
        algorithms,
      );

      const headers: Record<string, string> = {
        'Content-Type': contentTypeFor(absoluteOriginal),
        Vary: 'Accept-Encoding',
      };
      if (variant) {
        headers['Content-Encoding'] = getContentEncodingHeader(variant);
      }

      return {
        kind: 'file',
        filePath: variant
          ? absoluteOriginal + PRECOMPRESSED_EXTENSIONS[variant]
          : absoluteOriginal,
        headers,
      };
    },
  };
}
