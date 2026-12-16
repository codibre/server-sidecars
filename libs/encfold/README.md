# encfold

**Fold encodings at build time. Unfold the right one per request.**

Framework-agnostic utilities for **pre-compressed static sidecars** (brotli, zstd, gzip) and optional **Fastify** serving. Next.js (and other stacks) connect via **wirer** subpaths — not via the main export.

Inspired by the [multi-encoding compress proposal](https://github.com/vercel/next.js/pull/102407) for Next.js.

## Install

```bash
pnpm add -D encfold
```

**Node.js ≥ 22.15** (zstd in `zlib`).

The package exposes a bin: **`encfold`** (no custom repo script required).

## Core API (`encfold`)

```ts
import { precompressStaticAssets } from 'encfold';

await precompressStaticAssets({
  distDir: '/path/to/output', // must contain `static/`
});
```

Negotiation helpers (`negotiateEncodingOrder`, `pickPrecompressedVariant`, …) are exported from the same entry.

## CLI — precompress after build

| Command                                     | When to use                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **`encfold postbuild`**                     | Right after **`next build`**, with cwd = app root (uses `./.next`, **exits 1** if nothing to compress) |
| **`encfold precompress --dist-dir <path>`** | Any output tree with a `static/` folder (does not fail on empty)                                       |

```bash
next build && encfold postbuild
```

```bash
encfold --help
```

In a **pnpm/npm workspace** where `encfold` is a root devDependency but builds run inside `apps/my-app`:

```bash
pnpm -w exec encfold postbuild
```

(Must still run with cwd = the Next app so `./.next` resolves correctly.)

## Next.js — build pipeline

Next.js does **not** provide a supported `afterBuild` / `postBuild` callback in `next.config.js` ([discussion](https://github.com/vercel/next.js/discussions/29820)). Static chunks land under `.next/static` only when the build **finishes**, so encfold runs as a **separate step after** `next build` — not inside webpack.

You do **not** need a custom `scripts/encfold-postbuild.mjs` in your repo unless you have extra logic; use the **`encfold`** command from the package.

### Recommended wiring

**1. npm lifecycle (simplest for a single app)**

```json
{
  "scripts": {
    "build": "next build",
    "postbuild": "encfold postbuild"
  }
}
```

`npm run build` / `pnpm build` runs `next build`, then **`postbuild`** automatically ([npm lifecycle](https://docs.npmjs.com/cli/v10/using-npm/scripts#pre--post-scripts)).

**2. Explicit chain (Nx, Turbo, custom CI, Vercel)**

```bash
next build && encfold postbuild
```

On Vercel, set **Build Command** to that chain (or `pnpm build && pnpm exec encfold postbuild` if `postbuild` is not in `package.json`).

**3. Programmatic (tests, custom tooling)**

```ts
import { precompressNextStaticAssets } from 'encfold/next';

await precompressNextStaticAssets({ appDir: process.cwd() });
```

### `next.config` helper (`encfold/next`)

`withEncfold` only merges **recommended settings** (default `compress: false` when you serve static via encfold + compress dynamic routes elsewhere). It does **not** invoke precompression.

```ts
import type { NextConfig } from 'next';
import { withEncfold } from 'encfold/next';

const nextConfig: NextConfig = withEncfold({
  basePath: '/gestor',
  // compress: false is applied when omitted
});

export default nextConfig;
```

Constant for copy-paste: `ENCFOLD_POSTBUILD_COMMAND` → `'encfold postbuild'`.

### Runtime (custom server)

```ts
import { nextEncfoldFastifyPlugin } from 'encfold/next/fastify';

await server.register(nextEncfoldFastifyPlugin, {
  appDir: process.cwd(),
  basePath: '/gestor',
});
```

`encfold/next` itself has **no** Fastify requirement — the Next-specific wirer
lives in its own subpath (`encfold/next/fastify`), so Next-only consumers never
need `fastify` / `fastify-plugin` (the optional peers of the Fastify wirers)
installed.

## Fastify (`encfold/fastify`)

Generic static sidecar serving — you pass explicit paths (no framework defaults):

```ts
import { encfoldFastifyPlugin } from 'encfold/fastify';

await server.register(encfoldFastifyPlugin, {
  staticRoot: '/abs/path/to/static',
  staticUrlPrefix: '/assets',
});
```

## Testing (e2e)

The package e2e suite includes **`test/e2e/mini-next-app`**: a real minimal Next.js app (own `package.json`, **excluded** from the monorepo pnpm workspace). Tests run `npm ci`, `npm run build` (`next build` + `postbuild` → `encfold postbuild`), then HTTP checks via `nextEncfoldFastifyPlugin`.

Further e2e specs cover the CLI contract against the compiled bin (`test/e2e/cli.spec.ts`) and the **published artifact** — `npm pack` → install into a fresh project **without** Fastify peers → subpath imports, `withEncfold`, and the installed `encfold` bin (`test/e2e/consumer-package.spec.ts`).

## License

MIT
