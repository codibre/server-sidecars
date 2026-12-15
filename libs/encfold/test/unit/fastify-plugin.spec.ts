import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { encfoldFastifyPlugin } from '../../src/fastify-plugin.js';
import { nextEncfoldFastifyPlugin } from '../../src/next/fastify.js';
import { precompressStaticAssets } from '../../src/precompress-static-assets.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function getOnce(
  port: number,
  urlPath: string,
  acceptEncoding: string,
): Promise<http.IncomingMessage> {
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'GET',
        headers: { 'Accept-Encoding': acceptEncoding },
      },
      resolve,
    );
    req.on('error', reject);
    req.end();
  });
  await new Promise<void>((resolve, reject) => {
    res.on('error', reject);
    res.on('end', resolve);
    res.resume();
  });
  return res;
}

describe('encfoldFastifyPlugin', () => {
  it('serves precompressed static via HTTP (GET)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    const chunksDir = path.join(staticRoot, 'chunks');
    await fs.mkdir(chunksDir, { recursive: true });
    await fs.writeFile(path.join(chunksDir, 'app.js'), 'x'.repeat(2048));

    await precompressStaticAssets({
      distDir: root,
      algorithms: ['gzip', 'brotli'],
      threshold: 0,
    });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/app/_next/static',
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(port, '/app/_next/static/chunks/app.js', 'br');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['vary']).toBe('Accept-Encoding');
    await app.close();
  });

  it('serves uncompressed original when client rejects encodings', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    const chunksDir = path.join(staticRoot, 'chunks');
    await fs.mkdir(chunksDir, { recursive: true });
    const source = 'x'.repeat(2048);
    await fs.writeFile(path.join(chunksDir, 'app.js'), source);

    await precompressStaticAssets({
      distDir: root,
      algorithms: ['gzip', 'brotli'],
      threshold: 0,
    });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/app/_next/static',
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(
      port,
      '/app/_next/static/chunks/app.js',
      'identity',
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['vary']).toBe('Accept-Encoding');
    await app.close();
  });

  it('ignores non-GET requests', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });
    await fs.writeFile(path.join(staticRoot, 'app.js'), 'x'.repeat(2048));

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/assets',
    });
    app.post('/assets/app.js', async () => ({ ok: true }));

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/assets/app.js',
          method: 'POST',
        },
        resolve,
      );
      req.on('error', reject);
      req.end();
    });
    await new Promise<void>((resolve, reject) => {
      res.on('error', reject);
      res.on('end', resolve);
      res.resume();
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('normalizes staticUrlPrefix trailing slash', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });
    await fs.writeFile(path.join(staticRoot, 'app.js'), 'x'.repeat(2048));

    await precompressStaticAssets({
      distDir: root,
      algorithms: ['gzip'],
      threshold: 0,
    });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/assets/',
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(port, '/assets/app.js', 'gzip');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    await app.close();
  });

  it('rejects path traversal segments', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/assets',
    });
    app.get('/assets/*', async () => 'fallback');

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(port, '/assets/../secret', 'gzip');
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('does not intercept paths outside the static prefix', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/assets',
    });
    app.get('/health', async () => 'ok');

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(port, '/health', 'gzip');
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('joins array Accept-Encoding values', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });
    await fs.writeFile(path.join(staticRoot, 'app.js'), 'x'.repeat(2048));

    await precompressStaticAssets({
      distDir: root,
      algorithms: ['brotli', 'gzip'],
      threshold: 0,
    });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/assets',
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/assets/app.js',
          method: 'GET',
          headers: { 'Accept-Encoding': ['br', 'gzip'] },
        },
        resolve,
      );
      req.on('error', reject);
      req.end();
    });
    await new Promise<void>((resolve, reject) => {
      res.on('error', reject);
      res.on('end', resolve);
      res.resume();
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    await app.close();
  });

  it('sets Content-Type for css assets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fastify-'));
    tempDirs.push(root);
    const staticRoot = path.join(root, 'static');
    await fs.mkdir(staticRoot, { recursive: true });
    await fs.writeFile(
      path.join(staticRoot, 'styles.css'),
      `.x{${'color:red;'.repeat(200)}}`,
    );

    await precompressStaticAssets({
      distDir: root,
      algorithms: ['gzip'],
      threshold: 0,
    });

    const app = Fastify();
    await app.register(encfoldFastifyPlugin, {
      staticRoot,
      staticUrlPrefix: '/assets',
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(port, '/assets/styles.css', 'gzip');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/css; charset=utf-8');
    await app.close();
  });

  it('next wirer serves static with basePath', async () => {
    const appDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'encfold-next-app-'),
    );
    tempDirs.push(appDir);
    const staticDir = path.join(appDir, '.next', 'static', 'chunks');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(path.join(staticDir, 'page.js'), 'y'.repeat(2048));

    await precompressStaticAssets({
      distDir: path.join(appDir, '.next'),
      threshold: 0,
    });

    const app = Fastify();
    await app.register(nextEncfoldFastifyPlugin, {
      appDir,
      basePath: '/gestor',
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    const res = await getOnce(
      port,
      '/gestor/_next/static/chunks/page.js',
      'gzip',
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    await app.close();
  });
});
