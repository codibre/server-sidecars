# server-sidecars

Open-source monorepo for **HTTP server sidecars**: pre-compressed static assets, `Accept-Encoding` negotiation, and optional framework wirers.

Tooling follows the same shape as [fluent-iterable](https://github.com/codibre/fluent-iterable) (org **codibre**): **pnpm** workspaces, **Turborepo**, **config-loom**, **Vitest**, per-package **release-it** tags.

## Packages

| Package | npm | Description |
| -------- | --- | ----------- |
| [**encfold**](./libs/encfold) | [`encfold`](https://www.npmjs.com/package/encfold) | Core: build-time sidecars (brotli, zstd, gzip) + generic Fastify static serving |

Framework-specific wiring lives in **subpath exports** (e.g. `encfold/next`), not in the main entry — no runtime dependency on Next.js.

## Requirements

- Node.js **≥ 22.15** (zstd in `zlib`)

## Development

```bash
pnpm install
pnpm run build
pnpm test:cov
```

## License

MIT