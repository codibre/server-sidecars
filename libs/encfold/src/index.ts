export {
  getContentEncodingHeader,
  negotiateEncodingOrder,
  parseAcceptEncoding,
  pickPrecompressedVariant,
} from './accept-encoding.js';
export {
  CONTENT_ENCODING_NAMES,
  isPrecompressibleFile,
  PRECOMPRESSED_EXTENSIONS,
  STATIC_SIDECAR_ORDER,
} from './constants.js';
export {
  isZstdSupported,
  precompressStaticAssets,
} from './precompress-static-assets.js';
export type { CompressionAlgorithm, PrecompressOptions, PrecompressResult } from './types.js';
export { encfoldFastifyPlugin, default as fastifyPlugin } from './fastify-plugin.js';
export type { EncfoldFastifyOptions } from './fastify-plugin.js';