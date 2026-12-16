import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createStaticSidecarHandler } from '../sidecar-handler.js';
import {
  createBufferedCompressionHandler,
  type BufferedCompressionOptions,
} from '../dynamic-compression.js';
import { resolveNextEncfoldPaths } from './paths.js';

const HTTP_STATUS_INTERNAL_SERVER_ERROR = 500;

type NextRequestHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void> | void;

interface NextServerLike {
  prepare(): Promise<void>;
  getRequestHandler(): NextRequestHandler;
}

interface NextFactoryLike {
  (options: { dev: boolean; dir: string }): NextServerLike;
}

export interface NextStartOptions {
  /** Next.js app root (the directory containing `.next` after `next build`). */
  appDir: string;
  /** Explicit `basePath` override; when absent, read from the build output. */
  basePath?: string;
  port: number;
  hostname: string;
  /**
   * Dynamic response compression (buffered MVP: compress the whole body at
   * `res.end`, exact `Content-Length`). On by default — `next start` compresses
   * too (gzip), and encfold offers zstd/brotli/gzip with the same negotiation
   * policy as the static sidecar path. Pass `false` to disable, or an options
   * object to tune algorithms/threshold/cap.
   */
  dynamicCompression?: boolean | BufferedCompressionOptions;
}

export interface RunningNextStart {
  port: number;
  address: string;
  staticUrlPrefix: string;
  close(): Promise<void>;
}

/**
 * Read the resolved Next config snapshot written by `next build`. This avoids
 * parsing next.config.{mjs,js,ts} ourselves (any config format works) and
 * matches what the build actually produced.
 */
async function readBuiltBasePath(appDir: string): Promise<string | undefined> {
  const file = path.join(appDir, '.next', 'required-server-files.json');
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as { config?: { basePath?: unknown } };
    return typeof parsed.config?.basePath === 'string'
      ? parsed.config.basePath
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve `next` from the CONSUMER app (not from encfold — the lib never
 * depends on Next.js) and load it dynamically.
 */
async function loadNext(appDir: string): Promise<NextFactoryLike> {
  const requireFromApp = createRequire(path.join(appDir, 'noop.js'));
  let nextPath: string;
  try {
    nextPath = requireFromApp.resolve('next');
  } catch {
    throw new Error(
      `could not resolve 'next' from ${appDir} — run encfold next-start inside a Next.js app (with next installed)`,
    );
  }
  const imported = (await import(pathToFileURL(nextPath).href)) as {
    default?: NextFactoryLike;
  };
  if (typeof imported.default !== 'function') {
    throw new Error(
      `'next' at ${nextPath} has no callable default export — unexpected Next.js installation`,
    );
  }
  return imported.default;
}

/**
 * Boot a Next.js app (production mode) with encfold sidecar serving wired in
 * front of `/_next/static` — the transparent drop-in for `next start`.
 *
 * Everything except the static-prefix requests is handled by Next's own
 * request handler, so pages/SSR/API routes behave exactly like `next start`.
 */
export async function startNextWithSidecars(
  options: NextStartOptions,
): Promise<RunningNextStart> {
  const { appDir, port, hostname } = options;

  const next = await loadNext(appDir);
  const nextApp = next({ dev: false, dir: appDir });
  const handle = nextApp.getRequestHandler();
  await nextApp.prepare();

  let basePath = options.basePath;
  if (basePath === undefined) {
    basePath = await readBuiltBasePath(appDir);
  }
  if (basePath === undefined) {
    throw new Error(
      `could not read basePath from ${path.join(appDir, '.next', 'required-server-files.json')} — run \`next build\` first or pass --base-path`,
    );
  }

  const { staticRoot, staticUrlPrefix } = resolveNextEncfoldPaths({
    appDir,
    basePath,
  });
  const serveSidecars = createStaticSidecarHandler({
    staticRoot,
    staticUrlPrefix,
  });

  // Dynamic compression wraps everything the sidecar handler passes through —
  // static sidecars are committed with their own headers and never reach it,
  // so there is no double-compression path.
  const dynamicCompression = options.dynamicCompression;
  const compressDynamic =
    dynamicCompression === false
      ? undefined
      : createBufferedCompressionHandler(
          typeof dynamicCompression === 'object' ? dynamicCompression : {},
        );

  const runNext = (req: IncomingMessage, res: ServerResponse): void => {
    const handled = handle(req, res);
    if (handled instanceof Promise) {
      handled.catch((err: unknown) => {
        console.error(err);
        if (!res.headersSent) {
          res.writeHead(HTTP_STATUS_INTERNAL_SERVER_ERROR).end();
        }
      });
    }
  };

  const server: Server = createServer((req, res) => {
    serveSidecars(req, res, () => {
      if (compressDynamic) {
        compressDynamic(req, res, () => runNext(req, res));
      } else {
        runNext(req, res);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, hostname, resolve);
  });

  const address = server.address();
  const bound =
    typeof address === 'object' && address !== null ? address : undefined;

  return {
    port: bound?.port ?? port,
    address: bound?.address ?? hostname,
    staticUrlPrefix,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
