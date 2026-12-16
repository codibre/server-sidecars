/**
 * Next.js has no supported `afterBuild` hook in `next.config` (see
 * https://github.com/vercel/next.js/discussions/29820). Precompression must run
 * after `next build` when `.next/static` is fully written — use the CLI or npm
 * lifecycle scripts (documented in the encfold README).
 */

/** Minimal `next.config` shape encfold cares about (no `next` package import). */
export interface NextConfigLike {
  compress?: boolean;
  [key: string]: unknown;
}

/**
 * Merge recommended Next settings when you serve precompressed `/_next/static`
 * from a custom server and handle dynamic compression yourself — either with
 * encfold's `createBufferedCompressionHandler` (node:http flavor, mounted
 * after the sidecar handler) or with `@fastify/compress` (Fastify flavor).
 *
 * Does **not** run precompression — chain `encfold postbuild` after `next build`.
 */
export function withEncfold(config: NextConfigLike = {}): NextConfigLike {
  return {
    ...config,
    compress: config.compress ?? false,
  };
}

/** Command string for `package.json` / CI (requires `encfold` on PATH). */
export const ENCFOLD_POSTBUILD_COMMAND = 'encfold postbuild' as const;
