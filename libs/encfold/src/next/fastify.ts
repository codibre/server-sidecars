import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';

import { encfoldFastifyPlugin } from '../fastify-plugin.js';
import type { CompressionAlgorithm } from '../types.js';
import {
  resolveNextEncfoldPaths,
  type NextEncfoldPathsOptions,
} from './paths.js';

export interface NextEncfoldFastifyOptions extends NextEncfoldPathsOptions {
  algorithms?: CompressionAlgorithm[];
}

const nextEncfoldFastifyPluginImpl: FastifyPluginAsync<
  NextEncfoldFastifyOptions
> = async (fastify, options) => {
  const { staticRoot, staticUrlPrefix } = resolveNextEncfoldPaths(options);
  await fastify.register(encfoldFastifyPlugin, {
    staticRoot,
    staticUrlPrefix,
    algorithms: options.algorithms,
  });
};

export const nextEncfoldFastifyPlugin = fp(nextEncfoldFastifyPluginImpl, {
  name: 'next-encfold-fastify-plugin',
});
