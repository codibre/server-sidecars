import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';

import {
  createSidecarResolver,
  type SidecarResolverOptions,
} from './sidecar-resolver.js';

const HTTP_STATUS_OK = 200;

/** Connect/Express-style continuation: called when encfold does not own the request. */
export type SidecarNextFunction = (err?: unknown) => void;

/**
 * Framework-agnostic request handler that serves pre-compressed sidecars with
 * full Accept-Encoding negotiation — no Fastify (or any framework) required.
 *
 * Mount it in front of whatever handles the rest of your traffic (a Next.js
 * custom server, Express, a bare `node:http` server):
 *
 * ```js
 * const serveSidecars = createStaticSidecarHandler({
 *   staticRoot: '/abs/path/to/.next/static',
 *   staticUrlPrefix: '/my-app/_next/static',
 * });
 * createServer((req, res) => serveSidecars(req, res, () => handle(req, res)));
 * ```
 *
 * Non-GET requests, paths outside the prefix, traversal attempts and missing
 * files fall through to `next()`; the caller stays in charge of 404s.
 */
export function createStaticSidecarHandler(
  options: SidecarResolverOptions,
): (
  req: IncomingMessage,
  res: ServerResponse,
  next: SidecarNextFunction,
) => void {
  const resolver = createSidecarResolver(options);

  return (req, res, next) => {
    if (req.method !== 'GET') {
      next();
      return;
    }

    const urlPath = (req.url ?? '').split('?')[0] ?? '';
    const header = req.headers['accept-encoding'];
    const acceptEncoding = Array.isArray(header) ? header.join(', ') : header;

    const resolution = resolver.resolve(urlPath, acceptEncoding);
    if (resolution.kind === 'passthrough') {
      next();
      return;
    }

    res.writeHead(HTTP_STATUS_OK, resolution.headers);
    pipeline(createReadStream(resolution.filePath), res).catch(() => {
      // The file vanished or the client went away mid-stream; the response is
      // already committed, so tear the socket down instead of corrupting it.
      if (!res.writableEnded) {
        res.destroy();
      }
    });
  };
}
