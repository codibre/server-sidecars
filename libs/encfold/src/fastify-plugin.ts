import fs from 'node:fs';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';

import {
  getContentEncodingHeader,
  pickPrecompressedVariant,
} from './accept-encoding.js';
import { PRECOMPRESSED_EXTENSIONS, STATIC_SIDECAR_ORDER } from './constants.js';
import type { CompressionAlgorithm } from './types.js';

export interface EncfoldFastifyOptions {
  /** Absolute path to the directory that contains compressible static files on disk. */
  staticRoot: string;
  /** URL prefix for those assets (e.g. `/assets` or `/my-app/_next/static`). */
  staticUrlPrefix: string;
  algorithms?: CompressionAlgorithm[];
}

const HTTP_STATUS_OK = 200;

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

const encfoldFastifyPluginImpl: FastifyPluginAsync<
  EncfoldFastifyOptions
> = async (fastify, options) => {
  const staticUrlPrefix = options.staticUrlPrefix.endsWith('/')
    ? options.staticUrlPrefix.slice(0, -1)
    : options.staticUrlPrefix;
  const staticRoot = path.resolve(options.staticRoot);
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
    if (
      !fs.existsSync(absoluteOriginal) ||
      !fs.statSync(absoluteOriginal).isFile()
    ) {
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

    const contentType = contentTypeFor(absoluteOriginal);
    const fileToServe = variant
      ? absoluteOriginal + PRECOMPRESSED_EXTENSIONS[variant]
      : absoluteOriginal;

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      Vary: 'Accept-Encoding',
    };
    if (variant) {
      headers['Content-Encoding'] = getContentEncodingHeader(variant);
    }

    reply.hijack();
    reply.raw.writeHead(HTTP_STATUS_OK, headers);
    await pipeline(createReadStream(fileToServe), reply.raw);
  });
};

export const encfoldFastifyPlugin = fp(encfoldFastifyPluginImpl, {
  name: 'encfold-fastify-plugin',
});

export default encfoldFastifyPlugin;
