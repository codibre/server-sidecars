# encfold-e2e-mini-next

Minimal **Next.js** app used only by encfold e2e tests.

- Not listed in the root `pnpm-workspace.yaml` (install with **npm** inside this directory).
- E2e runs `npm ci` (or `npm install`), then **`npm run build`** (`next build` + `postbuild` → `encfold postbuild`).
- `next.config.mjs` dogfoods `withEncfold` from `encfold/next`, and `postbuild` runs the documented bare `encfold postbuild` command (default threshold).
- `basePath`: `/demo-app` — matches `nextEncfoldFastifyPlugin` in specs.

Do not import this package from production code.
