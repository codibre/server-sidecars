# sample-next-app

Minimal Next.js **output layout** for encfold e2e tests (`appDir` + `basePath`).

Tests copy this tree to a temp dir, write a compressible chunk at runtime, run
`precompressStaticAssets`, then start `nextEncfoldFastifyPlugin` on Fastify.