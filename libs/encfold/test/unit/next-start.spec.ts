import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  startNextWithSidecars,
  type RunningNextStart,
} from '../../src/next/start-server.js';

/**
 * Unit coverage for `startNextWithSidecars` boot/error paths using a fake
 * `next` package — a CJS module standing in for the real one, resolved from
 * the app dir exactly like the real installation. The real-Next serving
 * matrix (static sidecars + dynamic routes) lives in the e2e specs.
 */

const tempDirs: string[] = [];
const running: RunningNextStart[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    running.splice(0).map((run) => run.close().catch(() => undefined)),
  );
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/** Throwaway app dir with a fake `next` package installed. */
async function makeFakeApp(nextSource: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'encfold-fake-next-'));
  tempDirs.push(dir);
  const nextDir = path.join(dir, 'node_modules', 'next');
  await fs.mkdir(nextDir, { recursive: true });
  await fs.writeFile(
    path.join(nextDir, 'package.json'),
    JSON.stringify({
      name: 'next',
      version: '0.0.0-fake',
      main: 'index.js',
    }),
  );
  await fs.writeFile(path.join(nextDir, 'index.js'), nextSource);
  return dir;
}

/** The build snapshot `next build` writes; encfold reads basePath from it. */
async function writeBuildSnapshot(
  appDir: string,
  config: Record<string, unknown>,
): Promise<void> {
  await fs.mkdir(path.join(appDir, '.next'), { recursive: true });
  await fs.writeFile(
    path.join(appDir, '.next', 'required-server-files.json'),
    JSON.stringify({ config }),
  );
}

const ECHOING_NEXT = `module.exports = function fakeNext() {
  return {
    prepare: async () => {},
    getRequestHandler: () => (req, res) => {
      res.setHeader('content-type', 'text/html');
      const tiny = '<html>' + 't'.repeat(64) + '</html>';
      const big = '<html>' + 'x'.repeat(4096) + '</html>';
      res.end(req.url === '/fake/tiny' ? tiny : big);
    },
  };
};
`;

const REJECTING_NEXT = `module.exports = function fakeNext() {
  return {
    prepare: async () => {},
    getRequestHandler: () => async () => {
      throw new Error('fake handler boom');
    },
  };
};
`;

const NON_CALLABLE_NEXT = `module.exports = { notACallable: true };
`;

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** Raw node:http GET — fetch would transparently decode and hide the CE. */
function httpGet(
  port: number,
  urlPath: string,
  acceptEncoding?: string,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (acceptEncoding !== undefined) {
      headers['Accept-Encoding'] = acceptEncoding;
    }
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('startNextWithSidecars (fake next package)', () => {
  it('compresses dynamic responses with the default settings', async () => {
    const appDir = await makeFakeApp(ECHOING_NEXT);
    await writeBuildSnapshot(appDir, { basePath: '/fake' });
    const run = await startNextWithSidecars({
      appDir,
      port: 0,
      hostname: '127.0.0.1',
    });
    running.push(run);

    const res = await httpGet(run.port, '/fake/page', 'gzip, br, zstd');
    expect(res.status).toBe(200);
    // Server preference: zstd first even though the client listed gzip first.
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(String(res.headers['vary'])).toContain('Accept-Encoding');
    expect(zlib.zstdDecompressSync(res.body).toString()).toContain(
      'x'.repeat(4096),
    );
  });

  it('passes a dynamicCompression options object through to the handler', async () => {
    const appDir = await makeFakeApp(ECHOING_NEXT);
    await writeBuildSnapshot(appDir, { basePath: '/fake' });
    const run = await startNextWithSidecars({
      appDir,
      port: 0,
      hostname: '127.0.0.1',
      dynamicCompression: { threshold: 0 },
    });
    running.push(run);

    // 79 bytes: below the default 1024 threshold — compressed only because
    // the options object lowered it to 0, proving the passthrough works.
    const res = await httpGet(run.port, '/fake/tiny', 'zstd');
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(zlib.zstdDecompressSync(res.body).toString()).toBe(
      '<html>' + 't'.repeat(64) + '</html>',
    );
  });

  it('answers 500 when the Next handler rejects', async () => {
    // spyOn alone silences the real console.error and records the call.
    vi.spyOn(console, 'error');
    const appDir = await makeFakeApp(REJECTING_NEXT);
    await writeBuildSnapshot(appDir, { basePath: '/fake' });
    const run = await startNextWithSidecars({
      appDir,
      port: 0,
      hostname: '127.0.0.1',
    });
    running.push(run);

    const res = await httpGet(run.port, '/fake/page', 'zstd');
    expect(res.status).toBe(500);
    expect(res.body.length).toBe(0);
  });

  it('fails when the resolved next has no callable default export', async () => {
    const appDir = await makeFakeApp(NON_CALLABLE_NEXT);
    await expect(
      startNextWithSidecars({ appDir, port: 0, hostname: '127.0.0.1' }),
    ).rejects.toThrow(/no callable default export/);
  });

  it('fails when the build snapshot is missing', async () => {
    const appDir = await makeFakeApp(ECHOING_NEXT);
    await expect(
      startNextWithSidecars({ appDir, port: 0, hostname: '127.0.0.1' }),
    ).rejects.toThrow(/could not read basePath/);
  });

  it('fails when the snapshot basePath is not a string', async () => {
    const appDir = await makeFakeApp(ECHOING_NEXT);
    await writeBuildSnapshot(appDir, { basePath: 42 });
    await expect(
      startNextWithSidecars({ appDir, port: 0, hostname: '127.0.0.1' }),
    ).rejects.toThrow(/could not read basePath/);
  });
});
