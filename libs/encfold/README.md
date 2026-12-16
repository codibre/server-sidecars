# encfold

**Fold encodings at build time. Unfold the right one per request.**

Framework-agnostic utilities for **pre-compressed static sidecars** (brotli,
zstd, gzip), a framework-agnostic **`node:http` serving handler**, and optional
**Fastify** wirers. Next.js (and other stacks) connect via **wirer** subpaths —
not via the main export.

Inspired by the [multi-encoding compress proposal](https://github.com/vercel/next.js/pull/102407) for Next.js.

## Install

```bash
# Apps that serve sidecars at runtime (custom-server handler, Fastify wirer,
# or `withEncfold` in a next.config loaded by `next start`):
pnpm add encfold

# Build-time-only pipelines (postbuild CLI in CI; a proxy/CDN serves the
# sidecars): a dev dependency is enough.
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

### Sidecar pruning (default) and compression levels

`precompressStaticAssets` **prunes** brotli/zstd sidecars that are not smaller
than the gzip sidecar (`pruneWorseThanGzip: true` — opt out with
`pruneWorseThanGzip: false` or the CLI's `--no-prune`). The runtime negotiates
by sidecar *existence*, so a `.br`/`.zst` worse than `.gz` would cost bytes on
the wire for clients that prefer it; pruning keeps every emitted sidecar at or
better than the gzip fallback. Gzip stays the baseline — written whenever it
beats the flat file. When no gzip sidecar exists (gzip ≥ raw, or gzip not in
`algorithms`), the other algorithms compare against the flat file only.

Levels go through Node's documented APIs: brotli quality via `params` +
`BROTLI_PARAM_QUALITY`, zstd level via `params` + `ZSTD_c_compressionLevel`.
Node's one-shot zstd API **ignores** a top-level `{ level }` option, so
`zstdLevel` only has an effect through `params` (as of this fix — previously
it was silently dropped).

Negotiation helpers (`negotiateEncodingOrder`, `pickPrecompressedVariant`, …),
the framework-free serving handler `createStaticSidecarHandler` (plain
`node:http` — see Runtime below), and the dynamic compression handler
`createBufferedCompressionHandler` (see Dynamic compression below) are
exported from the same entry.

## CLI — precompress after build

| Command                                     | When to use                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **`encfold postbuild`**                     | Right after **`next build`**, with cwd = app root (uses `./.next`, **exits 1** if nothing to compress) |
| **`encfold precompress --dist-dir <path>`** | Any output tree with a `static/` folder (does not fail on empty)                                       |
| **`encfold next-start`**                    | Run a Next.js app serving sidecars — transparent drop-in for `next start`                              |

Both `postbuild` and `precompress` **prune** sidecars that are worse than the
gzip baseline by default; `--no-prune` restores the old behavior of emitting
every algorithm that beats the raw file. See [Sidecar pruning](#sidecar-pruning-default-and-compression-levels).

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

### Runtime — `encfold next-start` (simplest)

A transparent drop-in for `next start`: it boots your Next.js app and serves
`/_next/static` through the sidecar handler automatically. `basePath` is read
from the build output (`.next/required-server-files.json`); port/hostname
follow `$PORT`/`$HOSTNAME` (or `--port`/`--hostname`, `--dir`, `--base-path`).
Dynamic responses are compressed on the fly (see Dynamic compression); pass
`--no-dynamic-compression` to serve them raw. Pages, SSR and API routes are
handled by Next itself:

```json
{
  "scripts": {
    "start": "encfold next-start"
  }
}
```

Need custom logic (auth, extra routes, logging)? The command is a thin wrapper
over the same pieces — wire the handler yourself:

### Runtime (custom server — no Fastify required)

`createStaticSidecarHandler` is a plain `node:http` request handler — mount it
in front of anything (a Next custom server, Express, a bare
`http.createServer`). `encfold` is then a **runtime dependency** of your app:

```js
// server.mjs
import { createServer } from 'node:http';
import next from 'next';
import {
  createBufferedCompressionHandler,
  createStaticSidecarHandler,
} from 'encfold';
import { resolveNextEncfoldPaths } from 'encfold/next';

const nextApp = next({ dev: false });
const handle = nextApp.getRequestHandler();
await nextApp.prepare();

const { staticRoot, staticUrlPrefix } = resolveNextEncfoldPaths({
  appDir: process.cwd(),
  basePath: '/gestor',
});
const serveSidecars = createStaticSidecarHandler({
  staticRoot,
  staticUrlPrefix,
});
const compressDynamic = createBufferedCompressionHandler();

createServer((req, res) => {
  serveSidecars(req, res, () => {
    compressDynamic(req, res, () => handle(req, res));
  });
}).listen(3000);
```

Non-GET requests, paths outside the static prefix, traversal attempts and
missing files fall through to your handler — you stay in charge of pages and
404s. Negotiation (q-values, `*`, sidecar order, `Vary`) is identical to the
Fastify wirer: both share the same resolver.

Mount order matters: sidecars first (they commit their own `Content-Encoding`
and never reach the compression handler), dynamic compression second.

### Runtime (custom server — Fastify)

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

## Dynamic compression (node:http flavor)

`createBufferedCompressionHandler` compresses everything the static handler
passes through — SSR HTML, RSC payloads, API routes — with the same
negotiation machinery as the sidecar path. **MVP semantics: buffered.** The
whole response body is collected, compressed once at `res.end()`, and committed
with an exact `Content-Length` (no chunked encoding). Streaming compression
(per-chunk flushes) is a planned follow-up; buffering trades time-to-first-byte
for simplicity and bounded memory.

```ts
import { createBufferedCompressionHandler } from 'encfold';

const compressDynamic = createBufferedCompressionHandler({
  // algorithms?: ('zstd' | 'brotli' | 'gzip')[]  — default server order: zstd → brotli → gzip
  // threshold?: number                            — default 1024 bytes
  // maxBufferedBytes?: number                     — default 2 MiB
  // gzipLevel?, brotliQuality?, zstdLevel?        — request-time tuning (brotli q4 default)
});
```

Behavior worth knowing:

- **Server-preference negotiation.** Unlike the static path (client-preference,
  because serving any sidecar is zero-cost), dynamic compression costs CPU per
  response, so the server picks among client-accepted encodings in
  zstd → brotli → gzip order. `q=0` still rejects. Browser support for zstd
  content-encoding is now universal (Chrome/Edge 123+, Firefox 126+,
  Safari 26.3+), and zstd is the lightest per-request CPU of the three.
- **Content-type allowlist.** Only compressible types are touched
  (`text/html`, `application/json`, `+json`/`+xml` suffixes, js/css/svg/xml…).
  `text/event-stream`, `application/x-ndjson`, `octet-stream`, images and RSC
  flight payloads degrade to raw passthrough the moment their content-type is
  known — buffering a never-ending stream would hang the response.
- **Memory cap.** Responses above `maxBufferedBytes` (default 2 MiB) degrade
  mid-stream to raw passthrough.
- **Guards.** `HEAD`, 204/304, responses the app already encoded
  (`Content-Encoding` set), and bodies below the threshold pass through
  untouched. `res.flushHeaders()` is a no-op while buffering — Next.js calls
  it on the first streamed chunk of every SSR page.
- **`Vary: Accept-Encoding`** is merged in when a body is compressed.
- **Tuning differs from build time on purpose.** Per-request CPU favors lighter
  settings: brotli quality 4 (vs 11 at build — quality 11 has a heavy
  per-request performance impact), threshold 1024. Levels are passed through
  Node's documented `params` APIs (zstd included — a top-level `{ level }` is
  silently ignored by Node's one-shot zstd API).

### Fastify flavor: use `@fastify/compress` alongside

encfold does **not** implement dynamic compression for Fastify wirers. The
recommended pairing is `@fastify/compress` (v9+) registered next to encfold —
it supports zstd/brotli/gzip streaming with proper flush semantics, and
encfold's static replies are `reply.hijack()`ed, so `@fastify/compress` never
sees them (no double compression — pinned by e2e):

```ts
import Fastify from 'fastify';
import compress from '@fastify/compress';
import { nextEncfoldFastifyPlugin } from 'encfold/next/fastify';

const server = Fastify();
await server.register(compress); // dynamic responses
await server.register(nextEncfoldFastifyPlugin, { appDir, basePath }); // static sidecars
```

One divergence to know: `@fastify/compress` negotiates in **its own**
server-preference order (zstd → br → gzip → deflate) while encfold's static
path is client-preference. Both are valid HTTP (each response carries its own
`Content-Encoding` + `Vary`), so caches stay correct — but static and dynamic
responses for the same `Accept-Encoding` may pick different algorithms.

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
