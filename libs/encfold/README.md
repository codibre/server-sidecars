# encfold

**Fold encodings at build time. Unfold the right one per request.**

Framework-agnostic utilities for **pre-compressed static sidecars** (brotli, zstd, gzip) and optional **Fastify** serving. Next.js (and other stacks) connect via **wirer** subpaths — not via the main export.

Inspired by the [multi-encoding compress proposal](https://github.com/vercel/next.js/pull/102407) for Next.js.

## Install

```bash
pnpm add encfold
```

**Node.js ≥ 22.15** (zstd in `zlib`).

## Core API (`encfold`)

```ts
import { precompressStaticAssets } from 'encfold';

await precompressStaticAssets({
  distDir: '/path/to/output', // must contain `static/`
});
```

Negotiation helpers (`negotiateEncodingOrder`, `pickPrecompressedVariant`, …) are exported from the same entry.

## Fastify (`encfold/fastify`)

Generic static sidecar serving — you pass explicit paths (no framework defaults):

```ts
import { encfoldFastifyPlugin } from 'encfold/fastify';

await server.register(encfoldFastifyPlugin, {
  staticRoot: '/abs/path/to/static',
  staticUrlPrefix: '/assets',
});
```

Peers (install when using this subpath): `fastify`, `fastify-plugin`.

## Next.js wirer (`encfold/next`)

No `next` dependency at runtime; consumers already have Next installed.

```ts
import { precompressNextStaticAssets, nextEncfoldFastifyPlugin } from 'encfold/next';

await precompressNextStaticAssets({ appDir: process.cwd(), basePath: '/gestor' });

await server.register(nextEncfoldFastifyPlugin, {
  appDir: process.cwd(),
  basePath: '/gestor',
});
```

CLI after `next build` (defaults `--dist-dir` to `.next`):

```bash
npx encfold --dist-dir .next
```

Use `compress: false` in `next.config.js` when dynamic compression is handled by your custom server (e.g. `@fastify/compress`).

## License

MIT