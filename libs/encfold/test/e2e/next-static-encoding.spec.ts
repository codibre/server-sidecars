import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import compress from '@fastify/compress';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  buildMiniNextApp,
  encfoldCliPath,
  miniNextAppDir,
  miniNextBasePath,
  pickLargestStaticChunk,
} from './helpers.js';
import { nextEncfoldFastifyPlugin } from '../../src/next/fastify.js';
import {
  startNextWithSidecars,
  type RunningNextStart,
} from '../../src/next/start-server.js';
import { runDynamicMatrix, type DynamicPaths } from './dynamic-matrix.js';
import {
  runServingMatrix,
  type HttpResult,
  type ServingPaths,
} from './serving-matrix.js';

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Issue #6 acceptance, on the real build output: with default pruning, no
 * `.br`/`.zst` sidecar anywhere under `.next/static` may be as large as (or
 * larger than) its `.gz` baseline.
 */
async function expectPruneInvariant(appDir: string): Promise<void> {
  const staticRoot = path.join(appDir, '.next', 'static');
  const offenders: string[] = [];

  async function walk(dir: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.name.endsWith('.gz')) {
        continue;
      }
      const gzSize = (await fs.stat(full)).size;
      const base = full.slice(0, -'.gz'.length);
      for (const ext of ['.br', '.zst']) {
        const otherSize = await fs.stat(base + ext).then(
          (s) => s.size,
          () => undefined,
        );
        if (otherSize !== undefined && otherSize >= gzSize) {
          offenders.push(`${base}${ext}: ${otherSize} >= ${gzSize}`);
        }
      }
    }
  }

  await walk(staticRoot);
  expect(offenders).toEqual([]);
}

function httpGet(
  port: number,
  acceptEncoding: string | undefined,
  urlPath: string,
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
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
            contentLength: firstHeader(res.headers['content-length']),
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const dynamicPaths: DynamicPaths = {
  bigJsonUrl: `${miniNextBasePath}/api/big`,
  htmlUrl: `${miniNextBasePath}/html-big`,
  sseUrl: `${miniNextBasePath}/api/stream`,
};

interface SpawnedServer {
  proc: ChildProcess;
  port: number;
}

/**
 * Spawn a server process (the fixture's server.mjs or the compiled encfold
 * bin) and resolve once it logs its listening address. Both wirings log
 * `listening on http://<host>:<port>`.
 */
function spawnServer(
  command: string,
  args: string[],
  cwd: string,
): Promise<SpawnedServer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new Error(
          `server did not start within 120s\nstdout: ${stdout}\nstderr: ${stderr}`,
        ),
      );
    }, 120_000);
    const fail = (message: string): void => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new Error(`${message}\nstdout: ${stdout}\nstderr: ${stderr}`));
    };

    child.stdout?.on('data', (buf: Buffer) => {
      stdout += buf.toString();
      const match = stdout.match(/listening on http:\/\/[^:]+:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ proc: child, port: Number(match[1]) });
      }
    });
    child.stderr?.on('data', (buf: Buffer) => {
      stderr += buf.toString();
    });
    child.on('error', (err) => fail(`failed to spawn server: ${err.message}`));
    child.on('exit', (code) => fail(`server exited early (code ${code})`));
  });
}

describe('e2e: mini Next app static serving (npm build + encfold postbuild)', () => {
  let paths: ServingPaths;

  beforeAll(async () => {
    await buildMiniNextApp();

    const chunk = await pickLargestStaticChunk(miniNextAppDir);
    paths = {
      staticChunkPath: chunk.absolutePath,
      staticAssetUrl: `${miniNextBasePath}/_next/static/${chunk.relFromStatic}`,
      originalBytes: await fs.readFile(chunk.absolutePath),
    };

    // Default postbuild pruning (issue #6): gzip is the negotiation baseline
    // and brotli wins on real JS chunks; zstd MAY be pruned when it does not
    // beat gzip — so only .gz/.br are guaranteed on disk here. The serving
    // matrix handles both zstd states.
    await fs.access(`${paths.staticChunkPath}.gz`);
    await fs.access(`${paths.staticChunkPath}.br`);
    await expectPruneInvariant(miniNextAppDir);
  }, 600_000);

  describe('Fastify plugin wiring (encfold/next/fastify, in-process)', () => {
    let app: ReturnType<typeof Fastify> | undefined;
    let port = 0;

    beforeAll(async () => {
      app = Fastify();
      await app.register(nextEncfoldFastifyPlugin, {
        appDir: miniNextAppDir,
        basePath: miniNextBasePath,
      });
      await app.listen({ port: 0, host: '127.0.0.1' });
      port = (app.server.address() as { port: number }).port;
    });

    afterAll(async () => {
      await app?.close();
    });

    runServingMatrix(
      () => paths,
      (acceptEncoding, urlPath) =>
        httpGet(port, acceptEncoding, urlPath ?? paths.staticAssetUrl),
      miniNextBasePath,
    );
  });

  describe('Fastify flavor coexistence with @fastify/compress (README recommendation)', () => {
    let app: ReturnType<typeof Fastify> | undefined;
    let port = 0;

    beforeAll(async () => {
      app = Fastify();
      // README-recommended order: @fastify/compress for dynamic responses,
      // encfold for static sidecars.
      await app.register(compress, {});
      await app.register(nextEncfoldFastifyPlugin, {
        appDir: miniNextAppDir,
        basePath: miniNextBasePath,
      });
      // Stand-in dynamic route: the in-process Fastify flavor mounts no Next
      // handler, so this pins the coexistence contract (encfold's onRequest
      // hijack vs @fastify/compress' onSend), not Next.js routing itself.
      app.get('/api/dynamic-large', async () => ({
        data: 'encfold-coexist-'.repeat(200),
      }));
      await app.listen({ port: 0, host: '127.0.0.1' });
      port = (app.server.address() as { port: number }).port;
    });

    afterAll(async () => {
      await app?.close();
    });

    it('serves hijacked static sidecars byte-identical (no double compression)', async () => {
      const sidecar = await fs.readFile(`${paths.staticChunkPath}.br`);
      const res = await httpGet(port, 'br', paths.staticAssetUrl);
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBe('br');
      // Byte-identical to the on-disk sidecar: @fastify/compress never saw
      // the hijacked reply, so nothing re-encoded encfold's output.
      expect(res.body.equals(sidecar)).toBe(true);
    });

    it('lets @fastify/compress compress dynamic routes (zstd, server preference)', async () => {
      const res = await httpGet(port, 'gzip, br, zstd', '/api/dynamic-large');
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBe('zstd');
      // Header values are case-insensitive; @fastify/compress emits lowercase.
      expect((res.vary ?? '').toLowerCase()).toContain('accept-encoding');
      const decoded = zlib.zstdDecompressSync(res.body).toString();
      expect(decoded).toContain('encfold-coexist-');
    });

    it('leaves dynamic responses raw when the client sends no Accept-Encoding', async () => {
      const res = await httpGet(port, undefined, '/api/dynamic-large');
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBeUndefined();
      expect(res.body.toString()).toContain('encfold-coexist-');
    });
  });

  describe('app-owned server wiring (node:http handler, no Fastify)', () => {
    let proc: ChildProcess | undefined;
    let port = 0;

    beforeAll(async () => {
      const spawned = await spawnServer(
        process.execPath,
        ['server.mjs'],
        miniNextAppDir,
      );
      proc = spawned.proc;
      port = spawned.port;
    }, 600_000);

    afterAll(() => {
      proc?.kill('SIGTERM');
    });

    runServingMatrix(
      () => paths,
      (acceptEncoding, urlPath) =>
        httpGet(port, acceptEncoding, urlPath ?? paths.staticAssetUrl),
      miniNextBasePath,
    );

    // Dynamic compression is wired into the fixture's server.mjs (the same
    // createBufferedCompressionHandler + createStaticSidecarHandler pairing
    // the README documents for custom servers).
    runDynamicMatrix(
      () => dynamicPaths,
      (acceptEncoding, urlPath) =>
        httpGet(port, acceptEncoding, urlPath ?? dynamicPaths.bigJsonUrl),
    );
  });

  describe('CLI wiring (encfold next-start, spawned compiled bin)', () => {
    let proc: ChildProcess | undefined;
    let port = 0;

    beforeAll(async () => {
      const spawned = await spawnServer(
        process.execPath,
        [encfoldCliPath, 'next-start', '--port', '0'],
        miniNextAppDir,
      );
      proc = spawned.proc;
      port = spawned.port;
    }, 600_000);

    afterAll(() => {
      proc?.kill('SIGTERM');
    });

    runServingMatrix(
      () => paths,
      (acceptEncoding, urlPath) =>
        httpGet(port, acceptEncoding, urlPath ?? paths.staticAssetUrl),
      miniNextBasePath,
    );

    // next-start enables dynamic compression by default (parity with
    // `next start`, which gzips dynamic responses).
    runDynamicMatrix(
      () => dynamicPaths,
      (acceptEncoding, urlPath) =>
        httpGet(port, acceptEncoding, urlPath ?? dynamicPaths.bigJsonUrl),
    );
  });

  describe('CLI wiring (--no-dynamic-compression)', () => {
    let proc: ChildProcess | undefined;
    let port = 0;

    beforeAll(async () => {
      const spawned = await spawnServer(
        process.execPath,
        [
          encfoldCliPath,
          'next-start',
          '--port',
          '0',
          '--no-dynamic-compression',
        ],
        miniNextAppDir,
      );
      proc = spawned.proc;
      port = spawned.port;
    }, 600_000);

    afterAll(() => {
      proc?.kill('SIGTERM');
    });

    it('serves dynamic routes uncompressed even when the client accepts zstd', async () => {
      const res = await httpGet(port, 'zstd', dynamicPaths.bigJsonUrl);
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBeUndefined();
      expect(res.body.toString()).toContain('encfold-e2e-');
    });

    it('still serves static sidecars (the flag only disables dynamic compression)', async () => {
      const sidecar = await fs.readFile(`${paths.staticChunkPath}.br`);
      const res = await httpGet(port, 'br', paths.staticAssetUrl);
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBe('br');
      expect(res.body.equals(sidecar)).toBe(true);
    });
  });

  describe('in-process module API (startNextWithSidecars)', () => {
    let running: RunningNextStart | undefined;
    let port = 0;

    beforeAll(async () => {
      running = await startNextWithSidecars({
        appDir: miniNextAppDir,
        port: 0,
        hostname: '127.0.0.1',
      });
      port = running.port;
    }, 600_000);

    afterAll(async () => {
      await running?.close();
    });

    it('serves negotiated sidecars and delegates everything else to Next', async () => {
      const br = await fs.readFile(`${paths.staticChunkPath}.br`);

      const asset = await httpGet(port, 'br', paths.staticAssetUrl);
      expect(asset.status).toBe(200);
      expect(asset.contentEncoding).toBe('br');
      expect(asset.body.equals(br)).toBe(true);

      const original = await httpGet(port, 'identity', paths.staticAssetUrl);
      expect(original.status).toBe(200);
      expect(original.body.equals(paths.originalBytes)).toBe(true);

      const missing = await httpGet(
        port,
        'br',
        `${miniNextBasePath}/_next/static/chunks/does-not-exist.js`,
      );
      expect(missing.status).toBe(404);

      // No trailing slash: Next 308-redirects `/demo-app/` → `/demo-app`.
      const page = await httpGet(port, undefined, miniNextBasePath);
      expect(page.status).toBe(200);
    });

    it('fails clearly when run outside a Next.js app', async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'encfold-start-'),
      );
      try {
        await expect(
          startNextWithSidecars({
            appDir: tempDir,
            port: 0,
            hostname: '127.0.0.1',
          }),
        ).rejects.toThrow(/could not resolve 'next'/);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    // Dynamic compression is ON by default in startNextWithSidecars.
    runDynamicMatrix(
      () => dynamicPaths,
      (acceptEncoding, urlPath) =>
        httpGet(port, acceptEncoding, urlPath ?? dynamicPaths.bigJsonUrl),
    );
  });

  describe('in-process module API (dynamicCompression: false)', () => {
    let running: RunningNextStart | undefined;
    let port = 0;

    beforeAll(async () => {
      running = await startNextWithSidecars({
        appDir: miniNextAppDir,
        port: 0,
        hostname: '127.0.0.1',
        dynamicCompression: false,
      });
      port = running.port;
    }, 600_000);

    afterAll(async () => {
      await running?.close();
    });

    it('serves dynamic routes uncompressed but static sidecars normally', async () => {
      const res = await httpGet(port, 'zstd, br', dynamicPaths.bigJsonUrl);
      expect(res.status).toBe(200);
      expect(res.contentEncoding).toBeUndefined();
      expect(res.body.toString()).toContain('encfold-e2e-');

      const sidecar = await fs.readFile(`${paths.staticChunkPath}.br`);
      const asset = await httpGet(port, 'br', paths.staticAssetUrl);
      expect(asset.contentEncoding).toBe('br');
      expect(asset.body.equals(sidecar)).toBe(true);
    });
  });
});
