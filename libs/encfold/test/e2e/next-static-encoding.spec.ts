import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { nextEncfoldFastifyPlugin } from '../../src/next/fastify.js';
import { precompressStaticAssets } from '../../src/precompress-static-assets.js';

const fixtureSourceDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/sample-next-app',
);

const basePath = '/demo-app';
const chunkRel = 'chunks/entry.js';
const staticUrl = `${basePath}/_next/static/${chunkRel}`;

/** Compressible payload (evaluated at test runtime, not in the static fixture file). */
const chunkSource = `/* encfold e2e */\nexport const sample = ${JSON.stringify(
  'encfold-e2e-' + 'console.log(1);'.repeat(80) + 'x'.repeat(2048),
)};\n`;

interface HttpResult {
  status: number;
  contentEncoding: string | undefined;
  vary: string | undefined;
  body: Buffer;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value[0] : value;
}

async function getAsset(
  port: number,
  acceptEncoding: string | undefined,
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
        path: staticUrl,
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

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.next') {
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(from, to);
    } else {
      await fs.copyFile(from, to);
    }
  }
}

describe('e2e: nextEncfoldFastifyPlugin (sample Next static)', () => {
  let port: number;
  let app: ReturnType<typeof Fastify>;
  let appDir: string;
  let originalBytes: Buffer;
  let staticChunkPath: string;

  beforeAll(async () => {
    appDir = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-e2e-next-'));
    await copyDir(fixtureSourceDir, appDir);
    await fs.mkdir(path.join(appDir, '.next/static/chunks'), {
      recursive: true,
    });

    staticChunkPath = path.join(appDir, '.next/static', chunkRel);
    await fs.writeFile(staticChunkPath, chunkSource, 'utf8');
    originalBytes = Buffer.from(chunkSource, 'utf8');

    await precompressStaticAssets({
      distDir: path.join(appDir, '.next'),
      threshold: 0,
    });

    app = Fastify();
    await app.register(nextEncfoldFastifyPlugin, {
      appDir,
      basePath,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as { port: number }).port;
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(appDir, { recursive: true, force: true });
  });

  it('serves brotli sidecar when Accept-Encoding: br', async () => {
    const sidecar = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset(port, 'br');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('br');
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('serves gzip sidecar when Accept-Encoding: gzip', async () => {
    const sidecar = await fs.readFile(`${staticChunkPath}.gz`);
    const res = await getAsset(port, 'gzip');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('gzip');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('serves zstd sidecar when Accept-Encoding: zstd', async () => {
    const sidecar = await fs.readFile(`${staticChunkPath}.zst`);
    const res = await getAsset(port, 'zstd');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBe('zstd');
    expect(res.body.equals(sidecar)).toBe(true);
  });

  it('respects q-values (prefers br over gzip)', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset(port, 'br;q=1, gzip;q=0.5');
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('uses server sidecar order when client sends * (br over zstd over gzip)', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const res = await getAsset(port, '*');
    expect(res.contentEncoding).toBe('br');
    expect(res.body.equals(br)).toBe(true);
  });

  it('picks first acceptable encoding in client list when q is equal', async () => {
    const br = await fs.readFile(`${staticChunkPath}.br`);
    const zstd = await fs.readFile(`${staticChunkPath}.zst`);

    const allListed = await getAsset(port, 'br, zstd, gzip');
    expect(allListed.contentEncoding).toBe('br');
    expect(allListed.body.equals(br)).toBe(true);

    const zstdBeforeGzip = await getAsset(port, 'zstd, gzip');
    expect(zstdBeforeGzip.contentEncoding).toBe('zstd');
    expect(zstdBeforeGzip.body.equals(zstd)).toBe(true);
  });

  it('serves uncompressed original for identity (no Content-Encoding)', async () => {
    const res = await getAsset(port, 'identity');
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.vary).toBe('Accept-Encoding');
    expect(res.body.equals(originalBytes)).toBe(true);
  });

  it('serves uncompressed when Accept-Encoding is missing', async () => {
    const res = await getAsset(port, undefined);
    expect(res.status).toBe(200);
    expect(res.contentEncoding).toBeUndefined();
    expect(res.body.equals(originalBytes)).toBe(true);
  });
});
