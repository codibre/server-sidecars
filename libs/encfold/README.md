# encfold

**Fold encodings at build time. Unfold the right one per request.**

Pre-compress Next.js `/_next/static` assets into **brotli**, **zstd**, and **gzip** sidecars, then serve them from your **custom server** (Fastify plugin included). Works without waiting for built-in Next.js support.

Inspired by the [multi-encoding compress proposal](https://github.com/vercel/next.js/pull/102407) for Next.js — implemented as a standalone library.

## Install

```bash
pnpm add encfold
# optional, for the Fastify integration
pnpm add fastify
```

**Node.js ≥ 22.15** (zstd in `zlib`).

## Build step

After `next build`:

```bash
npx encfold --dist-dir .next
```

Or from code:

```ts
import { precompressStaticAssets } from 'encfold';

await precompressStaticAssets({ distDir: '.next' });
```

Set `compress: false` in `next.config.js` so only your server compresses dynamic responses.

## Fastify

```ts
import Fastify from 'fastify';
import compress from '@fastify/compress';
import next from 'next';
import { encfoldFastifyPlugin } from 'encfold/fastify';

const app = next({ dev: false });
await app.prepare();
const server = Fastify();
await server.register(encfoldFastifyPlugin, { appDir: process.cwd() });
await server.register(compress, { encodings: ['zstd', 'br', 'gzip'] });
server.all('*', (req, reply) => app.getRequestHandler()(req.raw, reply.raw));
await server.listen({ port: 3000, host: '0.0.0.0' });
```

Register **encfold before** `@fastify/compress` so hashed static files are served from disk sidecars; dynamic HTML/API still goes through compress.

## License

MIT