export { resolveNextEncfoldPaths } from './paths.js';
export type { NextEncfoldPaths, NextEncfoldPathsOptions } from './paths.js';
export { precompressNextStaticAssets } from './precompress.js';
export type { PrecompressNextStaticOptions } from './precompress.js';
export { ENCFOLD_POSTBUILD_COMMAND, withEncfold } from './build-integration.js';
export type { NextConfigLike } from './build-integration.js';
// NOTE: `nextEncfoldFastifyPlugin` intentionally lives behind its own subpath
// (`encfold/next/fastify`). Do NOT re-export it here: the Fastify wirer imports
// the optional `fastify-plugin` peer at module scope, which would make
// `encfold/next` unusable for Next-only consumers (ERR_MODULE_NOT_FOUND during
// `next build`). Pinned by test/e2e/consumer-package.spec.ts.
