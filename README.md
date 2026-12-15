# next-js-utils

Open-source monorepo for **Next.js utilities** maintained by [Codibre](https://github.com/codibre).

Tooling follows the same shape as [fluent-iterable](https://github.com/codibre/fluent-iterable): **pnpm** workspaces, **Turborepo**, **config-loom**, **Vitest**, per-package **release-it** tags.

## Packages

| Package | npm | Description |
| -------- | --- | ----------- |
| [**encfold**](./libs/encfold) | [`encfold`](https://www.npmjs.com/package/encfold) | Pre-compress `/_next/static` at build time (brotli, zstd, gzip) and serve sidecars from a custom server |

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