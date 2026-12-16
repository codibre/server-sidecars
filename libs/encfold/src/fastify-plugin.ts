import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';

import {
  createSidecarResolver,
  type SidecarResolverOptions,
} from './sidecar-resolver.js';

const HTTP_STATUS_OK = 200;

export type EncfoldFastifyOptions = SidecarResolverOptions;

const encfoldFastifyPluginImpl: FastifyPluginAsync<
  EncfoldFastifyOptions
> = async (fastify, options) => {
  const resolver = createSidecarResolver(options);

  fastify.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET') {
      return;
    }

    const url = request.url.split('?')[0] ?? '';
    const acceptEncodingHeader = request.headers['accept-encoding'];
    const acceptEncodingValue = Array.isArray(acceptEncodingHeader)
      ? acceptEncodingHeader.join(', ')
      : acceptEncodingHeader;

    const resolution = resolver.resolve(url, acceptEncodingValue);
    if (resolution.kind === 'passthrough') {
      return;
    }

    reply.hijack();
    reply.raw.writeHead(HTTP_STATUS_OK, resolution.headers);
    await pipeline(createReadStream(resolution.filePath), reply.raw);
  });
};

export const encfoldFastifyPlugin = fp(encfoldFastifyPluginImpl, {
  name: 'encfold-fastify-plugin',
});

export default encfoldFastifyPlugin;
