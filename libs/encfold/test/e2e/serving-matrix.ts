import fs from 'node:fs/promises';

import { expect, it } from 'vitest';

export interface HttpResult {
  status: number;
  contentEncoding: string | undefined;
  contentType: string | undefined;
  vary: string | undefined;
  contentLength: string | undefined;
  body: Buffer;
}

export interface ServingPaths {
  staticChunkPath: string;
  staticAssetUrl: string;
  originalBytes: Buffer;
}

export type ServingRequest = (
  acceptEncoding: string | undefined,
  urlPath?: string,
) => Promise<HttpResult>;

/**
 * The full serving matrix, runnable against ANY wiring that exposes the built
 * mini-app's static tree (the Fastify plugin, the plain node:http handler,
 * …). Call it inside a `describe()`; the its it registers run against the
 * live server through `request`.
 */
export function runServingMatrix(
  getPaths: () => ServingPaths,
  request: ServingRequest,
  basePath: string,
): void {
  it('serves brotli sidecar when Accept-Encoding: br', async () => {
    const sidecar = await fs.readFile(`${getPaths().staticChunkPath}.br`);
    const res = await request('br');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('br');
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('serves gzip sidecar when Accept-Encoding: gzip', async () => {
    const sidecar = await fs.readFile(`${getPaths().staticChunkPath}.gz`);
    const res = await request('gzip');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('gzip');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('serves zstd sidecar when Accept-Encoding: zstd', async () => {
    const sidecar = await fs.readFile(`${getPaths().staticChunkPath}.zst`);
    const res = await request('zstd');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('zstd');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('respects q-values (prefers br over gzip)', async () => {
    const br = await fs.readFile(`${getPaths().staticChunkPath}.br`);
    const res = await request('br;q=1, gzip;q=0.5');
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('uses server sidecar order when client sends * (br over zstd over gzip)', async () => {
    const br = await fs.readFile(`${getPaths().staticChunkPath}.br`);
    const res = await request('*');
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('picks first acceptable encoding in client list when q is equal', async () => {
    const br = await fs.readFile(`${getPaths().staticChunkPath}.br`);
    const zstd = await fs.readFile(`${getPaths().staticChunkPath}.zst`);

    const allListed = await request('br, zstd, gzip');
    expect(allListed.contentEncoding).toBe('br');
    expect(allListed.body.equals(br)).toBe(true);

    const zstdBeforeGzip = await request('zstd, gzip');
    expect(zstdBeforeGzip.contentEncoding).toBe('zstd');
    expect(zstdBeforeGzip.body.equals(zstd)).toBe(true);
  });

  it('serves uncompressed original for identity (no Content-Encoding)', async () => {
    const res = await request('identity');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.body.equals(getPaths().originalBytes)).toBe(true);
  });

  it('serves uncompressed when Accept-Encoding is missing', async () => {
    const res = await request(undefined);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.body.equals(getPaths().originalBytes)).toBe(true);
  });

  it('sets content-type and Vary on compressed responses', async () => {
    const res = await request('gzip');
    expect(res.status).toBe(200);
    expect(res.contentType).toBe('application/javascript; charset=utf-8');
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.contentEncoding).toBe('gzip');
  });

  it('serves sidecars for cache-busted URLs (query strings are ignored)', async () => {
    const br = await fs.readFile(`${getPaths().staticChunkPath}.br`);
    const res = await request('br', `${getPaths().staticAssetUrl}?v=123`);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('returns 404 for a missing asset under the static prefix', async () => {
    const res = await request(
      'br',
      `${basePath}/_next/static/chunks/does-not-exist.js`,
    );
    expect(res.status).toBe(404);
    expect(res.contentEncoding).toBeUndefined();
  });

  it('never serves files outside the static root (path traversal)', async () => {
    const encoded = await request(
      'br',
      `${basePath}/_next/static/chunks/%2e%2e%2f%2e%2e%2fpackage.json`,
    );
    expect(encoded.status).toBe(404);

    const raw = await request(
      'br',
      `${basePath}/_next/static/../../../package.json`,
    );
    expect(raw.status).toBe(404);
  });
}
