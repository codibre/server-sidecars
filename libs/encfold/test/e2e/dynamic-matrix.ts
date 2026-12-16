import zlib from 'node:zlib';

import { expect, it } from 'vitest';

import type { HttpResult, ServingRequest } from './serving-matrix.js';

export interface DynamicPaths {
  /** Large JSON route-handler response (above the compression threshold). */
  bigJsonUrl: string;
  /** force-dynamic SSR page: streamed via pipe-readable.js → res.flushHeaders(). */
  htmlUrl: string;
  /** text/event-stream route: must degrade to raw passthrough. */
  sseUrl: string;
}

const BIG_JSON_PAYLOAD = 'encfold-e2e-'.repeat(400);

function decompress(res: HttpResult): Buffer {
  switch (res.contentEncoding) {
    case 'zstd':
      return zlib.zstdDecompressSync(res.body);
    case 'br':
      return zlib.brotliDecompressSync(res.body);
    case 'gzip':
      return zlib.gunzipSync(res.body);
    default:
      return res.body;
  }
}

/**
 * The dynamic-compression matrix, runnable against ANY node:http wiring that
 * mounts `createBufferedCompressionHandler` in front of a real Next.js app
 * (the fixture's server.mjs, the `encfold next-start` bin, the in-process
 * `startNextWithSidecars` API). Call it inside a `describe()`; the `it`s it
 * registers run against the live server through `request`.
 *
 * NOTE: intentionally NOT run against the Fastify wiring — dynamic compression
 * is the node:http flavor's job; the Fastify flavor recommends
 * `@fastify/compress` alongside encfold (README: "Fastify flavor").
 */
export function runDynamicMatrix(
  getPaths: () => DynamicPaths,
  request: ServingRequest,
): void {
  it('compresses a large JSON API response with zstd (server preference)', async () => {
    const res = await request('gzip, br, zstd', getPaths().bigJsonUrl);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('zstd');
    expect(Number(res.contentLength)).toBe(res.body.length);
    expect(res.vary ?? '').toContain('Accept-Encoding');
    const parsed = JSON.parse(decompress(res).toString());
    expect(parsed.data).toBe(BIG_JSON_PAYLOAD);
  });

  it('compresses with brotli when only br is accepted', async () => {
    const res = await request('br', getPaths().bigJsonUrl);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('br');
    expect(Number(res.contentLength)).toBe(res.body.length);
    const parsed = JSON.parse(decompress(res).toString());
    expect(parsed.data).toBe(BIG_JSON_PAYLOAD);
  });

  it('serves identity clients the raw JSON (no wrapper, zero overhead)', async () => {
    const res = await request('identity', getPaths().bigJsonUrl);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    const parsed = JSON.parse(res.body.toString());
    expect(parsed.data).toBe(BIG_JSON_PAYLOAD);
  });

  it('compresses streamed SSR HTML (the Next flushHeaders no-op path)', async () => {
    const res = await request('gzip', getPaths().htmlUrl);
    expect(res.status).toBe(200);
    // If flushHeaders degraded the response, content-encoding would be absent
    // and this test would fail — pinning the buffered-mode semantics against
    // the real pipe-readable.js streaming path.
    expect(res.contentEncoding).toBe('gzip');
    expect(Number(res.contentLength)).toBe(res.body.length);
    const html = decompress(res).toString();
    expect(html).toContain('encfold html e2e');
    expect(html).toContain('&lt;div&gt;encfold&lt;/div&gt;');
  });

  it('passes text/event-stream through uncompressed', async () => {
    const res = await request('zstd', getPaths().sseUrl);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.body.toString()).toBe('data: hello\n\ndata: world\n\n');
  });
}
