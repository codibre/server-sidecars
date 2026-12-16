import http from 'node:http';
import fs from 'node:fs/promises';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  buildMiniNextApp,
  miniNextAppDir,
  miniNextBasePath,
  pickLargestStaticChunk,
} from './helpers.js';
import { nextEncfoldFastifyPlugin } from '../../src/next/fastify.js';

interface HttpResult {
  status: number;
  contentEncoding: string | undefined;
  contentType: string | undefined;
  vary: string | undefined;
  body: Buffer;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value[0] : value;
}

describe('e2e: mini Next app (npm build + encfold postbuild) + Fastify', () => {
  let port: number;
  let app: ReturnType<typeof Fastify>;
  let staticChunkPath: string;
  let staticAssetUrl: string;
  let originalBytes: Buffer;

  beforeAll(async () => {
    await buildMiniNextApp();

    const chunk = await pickLargestStaticChunk(miniNextAppDir);
    staticChunkPath = chunk.absolutePath;
    staticAssetUrl = `${miniNextBasePath}/_next/static/${chunk.relFromStatic}`;
    originalBytes = await fs.readFile(staticChunkPath);

    for (const ext of ['.br', '.gz', '.zst']) {
      await fs.access(`${staticChunkPath}${ext}`);
    }

    app = Fastify();
    await app.register(nextEncfoldFastifyPlugin, {
      appDir: miniNextAppDir,
      basePath: miniNextBasePath,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as { port: number }).port;
  }, 600_000);

  afterAll(async () => {
    // beforeAll may have failed (e.g. fixture install/build) — app can be unset
    await app?.close();
  });

  async function getAsset(
    acceptEncoding: string | undefined,
    urlPath: string = staticAssetUrl,
  ): Promise<HttpResult> {
    return await new Promise((resolve, reject) => {
      const headers: Record<string, string> = {};
      if (acceptEncoding !== undefined) {
        headers['Accept-Encoding'] = acceptEncoding;
      }
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method: 'GET',
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              contentEncoding: firstHeader(res.headers['content-encoding']),
              contentType: firstHeader(res.headers['content-type']),
              vary: firstHeader(res.headers['vary']),
              body: Buffer.concat(chunks),
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('serves brotli sidecar when Accept-Encoding: br', async () => {
    const sidecar = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset('br');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('br');
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('serves gzip sidecar when Accept-Encoding: gzip', async () => {
    const sidecar = await fs.readFile(`${staticChunkPath}.gz`);
    const res = await getAsset('gzip');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('gzip');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('serves zstd sidecar when Accept-Encoding: zstd', async () => {
    const sidecar = await fs.readFile(`${staticChunkPath}.zst`);
    const res = await getAsset('zstd');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('zstd');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('respects q-values (prefers br over gzip)', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset('br;q=1, gzip;q=0.5');
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('uses server sidecar order when client sends * (br over zstd over gzip)', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset('*');
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('picks first acceptable encoding in client list when q is equal', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const zstd = await fs.readFile(`${staticChunkPath}.zst`);

    const allListed = await getAsset('br, zstd, gzip');
    expect(allListed.contentEncoding).toBe('br');
    expect(allListed.body.equals(br)).toBe(true);

    const zstdBeforeGzip = await getAsset('zstd, gzip');
    expect(zstdBeforeGzip.contentEncoding).toBe('zstd');
    expect(zstdBeforeGzip.body.equals(zstd)).toBe(true);
  });

  it('serves uncompressed original for identity (no Content-Encoding)', async () => {
    const res = await getAsset('identity');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.body.equals(originalBytes)).toBe(true);
  });

  it('serves uncompressed when Accept-Encoding is missing', async () => {
    const res = await getAsset(undefined);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.body.equals(originalBytes)).toBe(true);
  });

  it('sets content-type and Vary on compressed responses', async () => {
    const res = await getAsset('gzip');
    expect(res.status).toBe(200);
    expect(res.contentType).toBe('application/javascript; charset=utf-8');
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.contentEncoding).toBe('gzip');
  });

  it('serves sidecars for cache-busted URLs (query strings are ignored)', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset('br', `${staticAssetUrl}?v=123`);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('returns 404 for a missing asset under the static prefix', async () => {
    const res = await getAsset(
      'br',
      `${miniNextBasePath}/_next/static/chunks/does-not-exist.js`,
    );
    expect(res.status).toBe(404);
    expect(res.contentEncoding).toBeUndefined();
  });

  it('never serves files outside the static root (path traversal)', async () => {
    const encoded = await getAsset(
      'br',
      `${miniNextBasePath}/_next/static/chunks/%2e%2e%2f%2e%2e%2fpackage.json`,
    );
    expect(encoded.status).toBe(404);

    const raw = await getAsset(
      'br',
      `${miniNextBasePath}/_next/static/../../../package.json`,
    );
    expect(raw.status).toBe(404);
  });
});
