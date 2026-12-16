/**
 * Custom Next.js server for the e2e fixture — serves the app with encfold's
 * framework-agnostic sidecar handler + buffered dynamic compression (no
 * Fastify anywhere in this app).
 *
 * Dogfoods the wiring real consumers ship: `encfold` is a runtime dependency
 * (see package.json), `next.config.mjs` uses `withEncfold`, and this server
 * imports the shipped handlers per request.
 */
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import next from 'next';

import {
  createBufferedCompressionHandler,
  createStaticSidecarHandler,
} from 'encfold';
import { resolveNextEncfoldPaths } from 'encfold/next';
import nextConfig from './next.config.mjs';

const appDir = path.dirname(fileURLToPath(import.meta.url));

const nextApp = next({ dev: false, dir: appDir });
const handle = nextApp.getRequestHandler();
await nextApp.prepare();

const { staticRoot, staticUrlPrefix } = resolveNextEncfoldPaths({
  appDir,
  basePath: nextConfig.basePath ?? '/',
});
const serveSidecars = createStaticSidecarHandler({
  staticRoot,
  staticUrlPrefix,
});
const compressDynamic = createBufferedCompressionHandler();

const port = Number(process.env.PORT ?? 3000);
const server = createServer((req, res) => {
  serveSidecars(req, res, () => {
    compressDynamic(req, res, () => {
      handle(req, res).catch((err) => {
        console.error(err);
        if (!res.headersSent) {
          res.writeHead(500).end();
        }
      });
    });
  });
});

server.listen(port, '127.0.0.1', () => {
  const { port: actualPort } = server.address();
  console.log(`encfold-e2e-server listening on http://127.0.0.1:${actualPort}`);
});
