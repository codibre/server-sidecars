import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe } from 'vitest';

import {
  buildMiniNextApp,
  miniNextAppDir,
  miniNextBasePath,
  pickLargestStaticChunk,
} from './helpers.js';
import { nextEncfoldFastifyPlugin } from '../../src/next/fastify.js';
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
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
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

    for (const ext of ['.br', '.gz', '.zst']) {
      await fs.access(`${paths.staticChunkPath}${ext}`);
    }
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

  describe('app-owned server wiring (node:http handler, no Fastify)', () => {
    let proc: ChildProcess | undefined;
    let port = 0;

    function spawnAppServer(): Promise<number> {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['server.mjs'], {
          cwd: miniNextAppDir,
          env: { ...process.env, PORT: '0' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        proc = child;

        let stdout = '';
        let stderr = '';
        const rejectWith = (message: string): void => {
          child.kill('SIGKILL');
          reject(new Error(`${message}\nstdout: ${stdout}\nstderr: ${stderr}`));
        };
        const timer = setTimeout(
          () => rejectWith('app server did not start within 120s'),
          120_000,
        );
        const fail = (message: string): void => {
          clearTimeout(timer);
          rejectWith(message);
        };

        child.stdout?.on('data', (buf: Buffer) => {
          stdout += buf.toString();
          const match = stdout.match(
            /encfold-e2e-server listening on http:\/\/127\.0\.0\.1:(\d+)/,
          );
          if (match) {
            clearTimeout(timer);
            resolve(Number(match[1]));
          }
        });
        child.stderr?.on('data', (buf: Buffer) => {
          stderr += buf.toString();
        });
        child.on('error', (err) =>
          fail(`failed to spawn app server: ${err.message}`),
        );
        child.on('exit', (code) =>
          fail(`app server exited early (code ${code})`),
        );
      });
    }

    beforeAll(async () => {
      port = await spawnAppServer();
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
  });
});
