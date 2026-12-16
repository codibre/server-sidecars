import { createServer, request as httpRequest, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createSidecarResolver } from '../../src/sidecar-resolver.js';
import { createStaticSidecarHandler } from '../../src/sidecar-handler.js';
import { precompressStaticAssets } from '../../src/precompress-static-assets.js';
import type { PrecompressOptions } from '../../src/types.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

interface TestRig {
  baseUrl: string;
  staticRoot: string;
  request(
    urlPath: string,
    headers?: Record<string, string>,
    method?: string,
  ): Promise<{
    status: number;
    contentEncoding: string | undefined;
    contentType: string | undefined;
    vary: string | undefined;
    body: Buffer;
  }>;
  close(): Promise<void>;
}

/**
 * Real `node:http` server: the handler owns `/assets/*`, everything else falls
 * through to a tiny fallback route that records passthroughs.
 */
async function startRig(
  precompressOptions?: Omit<PrecompressOptions, 'distDir'>,
): Promise<TestRig> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-handler-'));
  tempDirs.push(root);
  const staticRoot = path.join(root, 'static');
  await fs.mkdir(path.join(staticRoot, 'chunks'), { recursive: true });
  await fs.writeFile(
    path.join(staticRoot, 'chunks', 'app.js'),
    'console.log("app");'.repeat(500),
  );
  await fs.writeFile(path.join(staticRoot, 'styles.css'), 'body{}'.repeat(200));
  await precompressStaticAssets({
    distDir: root,
    threshold: 0,
    ...precompressOptions,
  });

  const handler = createStaticSidecarHandler({
    staticRoot,
    staticUrlPrefix: '/assets',
  });

  const server: Server = createServer((req, res) => {
    handler(req, res, () => {
      res.writeHead(204, { 'x-passthrough': '1' });
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };

  const port = address.port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    staticRoot,
    // NOTE: raw node:http, NOT fetch — fetch/undici transparently decodes
    // gzip/br/zstd responses, which would hide the actual sidecar bytes.
    async request(urlPath, headers = {}, method = 'GET') {
      return await new Promise((resolve, reject) => {
        const req = httpRequest(
          { hostname: '127.0.0.1', port, path: urlPath, method, headers },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                contentEncoding: res.headers['content-encoding'],
                contentType: res.headers['content-type'],
                vary: res.headers['vary'],
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
    },
    close() {
      return new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}

describe('createStaticSidecarHandler (node:http, no framework)', () => {
  it('serves the brotli sidecar for Accept-Encoding: br', async () => {
    const rig = await startRig();
    try {
      const sidecar = await fs.readFile(
        path.join(rig.staticRoot, 'chunks/app.js.br'),
      );
      const res = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': 'br',
      });
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBe('br');
      expect(res.vary).toBe('Accept-Encoding');
      expect(res.body.equals(sidecar)).toBe(true);
    } finally {
      await rig.close();
    }
  });

  it('serves gzip and zstd sidecars per Accept-Encoding', async () => {
    const rig = await startRig();
    try {
      const gz = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': 'gzip',
      });
      expect(gz.contentEncoding).toBe('gzip');
      expect(
        gz.body.equals(
          await fs.readFile(path.join(rig.staticRoot, 'chunks/app.js.gz')),
        ),
      ).toBe(true);

      const zstd = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': 'zstd',
      });
      expect(zstd.contentEncoding).toBe('zstd');
      expect(
        zstd.body.equals(
          await fs.readFile(path.join(rig.staticRoot, 'chunks/app.js.zst')),
        ),
      ).toBe(true);
    } finally {
      await rig.close();
    }
  });

  it('serves the original for identity and missing Accept-Encoding', async () => {
    const rig = await startRig();
    try {
      const original = await fs.readFile(
        path.join(rig.staticRoot, 'chunks/app.js'),
      );
      for (const header of ['identity', undefined]) {
        const res = await rig.request(
          '/assets/chunks/app.js',
          header === undefined ? {} : { 'Accept-Encoding': header },
        );
        expect(res.status).toBe(200);
        expect(res.contentEncoding).toBeUndefined();
        expect(res.vary).toBe('Accept-Encoding');
        expect(res.body.equals(original)).toBe(true);
      }
    } finally {
      await rig.close();
    }
  });

  it('honors q-values and server order for *', async () => {
    const rig = await startRig();
    try {
      const qValues = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': 'gzip;q=0.9, br;q=0.1',
      });
      expect(qValues.contentEncoding).toBe('gzip');

      const wildcard = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': '*',
      });
      expect(wildcard.contentEncoding).toBe('br');
    } finally {
      await rig.close();
    }
  });

  it('serves gzip when brotli was pruned as worse than gzip (issue #6)', async () => {
    // brotliQuality 0 makes .br worse than .gz on this fixture, so the
    // default prune rule drops it while gzip (and zstd) survive.
    const rig = await startRig({ brotliQuality: 0 });
    try {
      const base = path.join(rig.staticRoot, 'chunks/app.js');
      const brExists = await fs.stat(`${base}.br`).then(
        () => true,
        () => false,
      );
      expect(brExists).toBe(false);

      // A client accepting br AND gzip gets the gzip sidecar: negotiation
      // skips the missing variant instead of serving a worse encoding.
      const res = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': 'br, gzip',
      });
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBe('gzip');
      expect(res.body.equals(await fs.readFile(`${base}.gz`))).toBe(true);

      // A br-only client falls back to the original bytes — graceful, not an
      // error, and never the pruned (worse) encoding.
      const brOnly = await rig.request('/assets/chunks/app.js', {
        'Accept-Encoding': 'br',
      });
      expect(brOnly.status).toBe(200);
      expect(brOnly.contentEncoding).toBeUndefined();
      expect(brOnly.body.equals(await fs.readFile(base))).toBe(true);
    } finally {
      await rig.close();
    }
  });

  it('sets content-type per file extension', async () => {
    const rig = await startRig();
    try {
      const js = await rig.request('/assets/chunks/app.js');
      expect(js.contentType).toBe('application/javascript; charset=utf-8');
      const css = await rig.request('/assets/styles.css');
      expect(css.contentType).toBe('text/css; charset=utf-8');
    } finally {
      await rig.close();
    }
  });

  it('ignores query strings when resolving', async () => {
    const rig = await startRig();
    try {
      const sidecar = await fs.readFile(
        path.join(rig.staticRoot, 'chunks/app.js.br'),
      );
      const res = await rig.request('/assets/chunks/app.js?v=42', {
        'Accept-Encoding': 'br',
      });
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBe('br');
      expect(res.body.equals(sidecar)).toBe(true);
    } finally {
      await rig.close();
    }
  });

  it('passes through non-GET, outside-prefix and missing files', async () => {
    const rig = await startRig();
    try {
      const post = await rig.request('/assets/chunks/app.js', {}, 'POST');
      expect(post.status).toBe(204);
      expect(post.body.length).toBe(0);

      const outside = await rig.request('/other', { 'Accept-Encoding': 'br' });
      expect(outside.status).toBe(204);

      // node:http sends the path verbatim (no client-side normalization),
      // so this pins the resolver guard through the full handler wiring.
      const traversal = await rig.request('/assets/../secret.txt', {
        'Accept-Encoding': 'br',
      });
      expect(traversal.status).toBe(204);
      expect(traversal.body.toString()).not.toContain('TOP-SECRET');

      const missing = await rig.request('/assets/chunks/nope.js', {
        'Accept-Encoding': 'br',
      });
      expect(missing.status).toBe(204);

      const barePrefix = await rig.request('/assets', {
        'Accept-Encoding': 'br',
      });
      expect(barePrefix.status).toBe(204);
    } finally {
      await rig.close();
    }
  });
});

describe('createSidecarResolver traversal guard', () => {
  it('refuses to resolve paths that escape the static root', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-guard-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });
    await fs.writeFile(path.join(root, 'secret.txt'), 'TOP-SECRET');
    await fs.writeFile(path.join(staticRoot, 'app.js'), 'x');

    const resolver = createSidecarResolver({
      staticRoot,
      staticUrlPrefix: '/assets',
    });

    // NOTE: fetch/undici (and the WHATWG URL parser) normalize `..` and
    // `%2e%2e` client-side, so an HTTP-level test would only pin the client.
    // The guard itself is pinned here, deterministically.
    for (const urlPath of [
      '/assets/../secret.txt',
      '/assets/..',
      '/assets/chunks/../../secret.txt',
      '/assets/%2e%2e%2fsecret.txt',
      '/assets/',
    ]) {
      expect(resolver.resolve(urlPath, 'br').kind, urlPath).toBe('passthrough');
    }
  });
});
