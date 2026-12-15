import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createReadStream } from 'node:fs';

import type { FastifyPluginAsync } from 'fastify';

import { getContentEncodingHeader, pickPrecompressedVariant } from './accept-encoding.js';
import { PRECOMPRESSED_EXTENSIONS, STATIC_SIDECAR_ORDER } from './constants.js';
import type { CompressionAlgorithm } from './types.js';

export interface EncfoldFastifyOptions {
  /** Next.js app directory (contains `.next`). */
  appDir: string;
  /** URL prefix for static chunks (default `/_next/static`). */
  staticUrlPrefix?: string;
  /** Filesystem path under `appDir` (default `.next/static`). */
  staticRoot?: string;
  algorithms?: CompressionAlgorithm[];
}

const sidecarCache = new Map<string, boolean>();

function sidecarExists(filePath: string): boolean {
  let exists = sidecarCache.get(filePath);
  if (exists === undefined) {
    exists = fs.existsSync(filePath);
    sidecarCache.set(filePath, exists);
  }
  return exists;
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

export const encfoldFastifyPlugin: FastifyPluginAsync<EncfoldFastifyOptions> = async (
  fastify,
  options,
) => {
  const staticUrlPrefix = options.staticUrlPrefix ?? '/_next/static';
  const staticRoot = path.resolve(
    options.appDir,
    options.staticRoot ?? path.join('.next', 'static'),
  );
  const algorithms = options.algorithms ?? STATIC_SIDECAR_ORDER;

  fastify.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET') {
      return;
    }

    const url = request.url.split('?')[0] ?? '';
    if (!url.startsWith(staticUrlPrefix)) {
      return;
    }

    const relativePath = url.slice(staticUrlPrefix.length).replace(/^\/+/, '');
    if (!relativePath || relativePath.includes('..')) {
      return;
    }

    const absoluteOriginal = path.join(staticRoot, relativePath);
    if (!fs.existsSync(absoluteOriginal) || !fs.statSync(absoluteOriginal).isFile()) {
      return;
    }

    const acceptEncodingHeader = request.headers['accept-encoding'];
    const acceptEncodingValue = Array.isArray(acceptEncodingHeader)
      ? acceptEncodingHeader.join(', ')
      : acceptEncodingHeader;
    const variant = pickPrecompressedVariant(
      acceptEncodingValue,
      absoluteOriginal,
      sidecarExists,
      algorithms,
    );

    if (!variant) {
      return;
    }

    const sidecarPath = absoluteOriginal + PRECOMPRESSED_EXTENSIONS[variant];
    const contentType = contentTypeFor(absoluteOriginal);

    reply.header('Content-Type', contentType);
    reply.header('Content-Encoding', getContentEncodingHeader(variant));
    reply.header('Vary', 'Accept-Encoding');

    reply.hijack();
    await pipeline(createReadStream(sidecarPath), reply.raw);
  });
};

export default encfoldFastifyPlugin;