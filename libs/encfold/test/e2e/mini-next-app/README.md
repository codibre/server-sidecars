# encfold-e2e-mini-next

Minimal **Next.js** app used only by encfold e2e tests.

- Not listed in the root `pnpm-workspace.yaml` (install with **npm** inside this directory).
- E2e runs `npm ci` (or `npm install`), then **`npm run build`** (`next build` + `postbuild` → `encfold postbuild`).
- `encfold` is a **runtime dependency** (not a devDependency): `next.config.mjs` dogfoods `withEncfold` from `encfold/next`, and `server.mjs` (custom Next server, **no Fastify**) serves `/_next/static` through `createStaticSidecarHandler` from `encfold` — the wiring real consumers ship.
- `postbuild` runs the documented bare `encfold postbuild` command (default threshold).
- `basePath`: `/demo-app` — matches the specs.

Do not import this package from production code.
