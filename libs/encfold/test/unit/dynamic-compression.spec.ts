import { createServer, request as httpRequest, type Server } from 'node:http';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createBufferedCompressionHandler,
  type BufferedCompressionOptions,
} from '../../src/dynamic-compression.js';

const BIG_HTML =
  '<!doctype html><html><body>' +
  '<p>encfold payload</p>'.repeat(120) +
  '</body></html>';
const TINY_HTML = '<b>hi</b>';

interface RigResult {
  status: number;
  statusMessage: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

interface TestRig {
  request(
    urlPath: string,
    headers?: Record<string, string>,
    method?: string,
  ): Promise<RigResult>;
  close(): Promise<void>;
}

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

function decompress(body: Buffer, encoding: string | undefined): Buffer {
  switch (encoding) {
    case 'zstd':
      return zlib.zstdDecompressSync(body);
    case 'br':
      return zlib.brotliDecompressSync(body);
    case 'gzip':
      return zlib.gunzipSync(body);
    default:
      return body;
  }
}

let endCbFired = false;
let endCbOnlyFired = false;
let writeCbFired = false;

/**
 * Real `node:http` server: the compression handler wraps a tiny route table
 * that mimics framework response styles (setHeader-only, writeHead, streams,
 * guards). NOTE: raw node:http, NOT fetch — fetch/undici transparently decodes
 * gzip/br/zstd, which would hide the actual encoding decision.
 */
async function startRig(
  options?: BufferedCompressionOptions,
): Promise<TestRig> {
  const handler = createBufferedCompressionHandler(options);

  const routes: Record<
    string,
    (res: import('node:http').ServerResponse) => void
  > = {
    '/html': (res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      const half = Math.floor(BIG_HTML.length / 2);
      res.write(BIG_HTML.slice(0, half));
      res.end(BIG_HTML.slice(half));
    },
    '/html-wh': (res) => {
      res.writeHead(201, 'Created', {
        'content-type': 'text/html',
        'x-custom': 'yes',
      });
      res.end(BIG_HTML);
    },
    '/status201': (res) => {
      res.statusCode = 201;
      res.setHeader('content-type', 'text/html');
      res.end(BIG_HTML);
    },
    '/json': (res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: 'x'.repeat(2048) }));
    },
    '/ldjson': (res) => {
      res.setHeader('content-type', 'application/ld+json');
      res.end(JSON.stringify({ '@type': 'x'.repeat(2048) }));
    },
    '/tiny': (res) => {
      res.setHeader('content-type', 'text/html');
      res.end(TINY_HTML);
    },
    '/compressible-small': (res) => {
      res.setHeader('content-type', 'text/html');
      res.end('a'.repeat(200));
    },
    '/sse': (res) => {
      res.setHeader('content-type', 'text/event-stream');
      res.write('data: hello\n\n');
      setTimeout(() => {
        res.write('data: world\n\n');
        res.end();
      }, 25);
    },
    '/rsc': (res) => {
      res.setHeader('content-type', 'text/x-component');
      res.end(BIG_HTML);
    },
    '/octet': (res) => {
      res.setHeader('content-type', 'application/octet-stream');
      res.end(Buffer.from(BIG_HTML));
    },
    '/preset-ce': (res) => {
      res.setHeader('content-type', 'text/html');
      res.setHeader('content-encoding', 'gzip');
      res.end(zlib.gzipSync(BIG_HTML));
    },
    '/nocontent': (res) => {
      res.statusCode = 204;
      res.end();
    },
    '/notmodified': (res) => {
      res.statusCode = 304;
      res.setHeader('etag', '"abc"');
      res.end();
    },
    '/nf-html': (res) => {
      res.statusCode = 404;
      res.setHeader('content-type', 'text/html');
      res.end(BIG_HTML);
    },
    '/vary-custom': (res) => {
      res.setHeader('content-type', 'text/html');
      res.setHeader('vary', 'X-Custom');
      res.end(BIG_HTML);
    },
    '/vary-dup': (res) => {
      res.setHeader('content-type', 'text/html');
      res.setHeader('vary', 'X-Custom, accept-encoding');
      res.end(BIG_HTML);
    },
    '/flush': (res) => {
      res.setHeader('content-type', 'text/html');
      // The Next.js App Router pattern (pipe-readable.js): flushHeaders()
      // on the first streamed chunk. Must be a no-op while buffering.
      res.flushHeaders();
      const half = Math.floor(BIG_HTML.length / 2);
      res.write(BIG_HTML.slice(0, half));
      setTimeout(() => {
        res.write(BIG_HTML.slice(half));
        res.end();
      }, 25);
    },
    '/stray-write': (res) => {
      res.setHeader('content-type', 'text/html');
      res.end(BIG_HTML);
      // Framework bug: write after end. Must not corrupt the wire.
      res.write('STRAY-AFTER-END');
    },
    '/double-end': (res) => {
      res.setHeader('content-type', 'text/html');
      res.end(BIG_HTML);
      res.end();
    },
    '/cb': (res) => {
      endCbFired = false;
      res.setHeader('content-type', 'text/html');
      res.end(BIG_HTML, () => {
        endCbFired = true;
      });
    },
    '/multi-chunk': (res) => {
      res.setHeader('content-type', 'text/html');
      res.write('a'.repeat(500), 'ascii');
      res.write(Buffer.from('b'.repeat(500)));
      res.end('c'.repeat(500));
    },
    '/no-ct': (res) => {
      // No content-type at all: the allowlist is conservative, stay raw.
      res.end(BIG_HTML);
    },
    '/wh-2arg': (res) => {
      // writeHead(status, headers) form.
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(BIG_HTML);
    },
    '/wh-hdrs-only': (res) => {
      // writeHead(headers) form — not a documented Node overload (vanilla
      // Node throws ERR_HTTP_INVALID_STATUS_CODE), but the wrapper's
      // normalization accepts it and commits with the default 200.
      const writeHeadersOnly = res.writeHead as unknown as (
        headers: Record<string, string>,
      ) => void;
      writeHeadersOnly({ 'content-type': 'text/html' });
      res.end(BIG_HTML);
    },
    '/wh-sse': (res) => {
      // writeHead with a non-compressible type: degrade and commit the
      // captured headers uncompressed (no writeHead re-entry).
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: a\n\n');
      res.end('data: b\n\n');
    },
    '/wh-sse-reason': (res) => {
      // Same, but with an explicit reason phrase to preserve on degrade.
      res.writeHead(200, 'Streaming Not Started', {
        'content-type': 'text/event-stream',
      });
      res.end('data: b\n\n');
    },
    '/end-cb': (res) => {
      // res.end(callback): the function is the completion callback, never
      // body content (regression: it used to be stringified into the body).
      res.setHeader('content-type', 'text/html');
      res.write(BIG_HTML);
      res.end(() => {
        endCbOnlyFired = true;
      });
    },
    '/end-single-big': (res) => {
      // One final chunk bigger than the cap: degrade at end() time.
      res.setHeader('content-type', 'text/html');
      res.end(BIG_HTML);
    },
    '/wh-bad-status': (res) => {
      // Invalid status: Node throws when the compressed headers commit.
      res.writeHead(999999, { 'content-type': 'text/html' });
      res.end(BIG_HTML);
    },
    '/wh-bad-status-sse': (res) => {
      // Invalid status + non-compressible type: throws inside degradeNow.
      res.writeHead(999999, { 'content-type': 'text/event-stream' });
      res.end('x');
    },
    '/write-cb': (res) => {
      res.setHeader('content-type', 'text/html');
      const half = Math.floor(BIG_HTML.length / 2);
      res.write(BIG_HTML.slice(0, half), () => {
        writeCbFired = true;
      });
      res.end(BIG_HTML.slice(half), 'utf8');
    },
    '/weird-chunks': (res) => {
      res.setHeader('content-type', 'text/html');
      res.write('a'.repeat(2000));
      res.write(new TextEncoder().encode('b'.repeat(2000)).buffer);
      res.write(42);
      res.end();
    },
  };

  const server: Server = createServer((req, res) => {
    handler(req, res, () => {
      const urlPath = (req.url ?? '').split('?')[0] ?? '';
      const route = routes[urlPath];
      if (!route) {
        res.statusCode = 404;
        res.setHeader('content-type', 'text/plain');
        res.end('not found');
        return;
      }
      route(res);
    });
  });
  servers.push(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  return {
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
                statusMessage: res.statusMessage ?? '',
                headers: res.headers,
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
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function headerString(
  value: string | string[] | undefined,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value.join(', ') : value;
}

describe('createBufferedCompressionHandler — negotiation', () => {
  it('picks zstd by server preference when the client lists several', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', {
      'Accept-Encoding': 'gzip, br, zstd',
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(decompress(res.body, 'zstd').toString()).toBe(BIG_HTML);
  });

  it('picks brotli over gzip when zstd is not accepted', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', { 'Accept-Encoding': 'gzip, br' });
    expect(res.headers['content-encoding']).toBe('br');
    expect(decompress(res.body, 'br').toString()).toBe(BIG_HTML);
  });

  it('sends gzip when it is the only accepted encoding', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(decompress(res.body, 'gzip').toString()).toBe(BIG_HTML);
  });

  it('expands * to the server-preference order (zstd)', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', { 'Accept-Encoding': '*' });
    expect(res.headers['content-encoding']).toBe('zstd');
  });

  it('honors q=0 rejection even when the client lists it first', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', {
      'Accept-Encoding': 'zstd;q=0, br',
    });
    expect(res.headers['content-encoding']).toBe('br');
  });

  it('passes through identity, missing header and unoffered encodings', async () => {
    const rig = await startRig();
    for (const header of ['identity', undefined, 'deflate']) {
      const res = await rig.request(
        '/html',
        header === undefined ? {} : { 'Accept-Encoding': header },
      );
      expect(res.status).toBe(200);
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.body.toString()).toBe(BIG_HTML);
    }
  });

  it('respects the algorithms option (gzip only)', async () => {
    const rig = await startRig({ algorithms: ['gzip'] });
    const res = await rig.request('/html', {
      'Accept-Encoding': 'zstd, br, gzip',
    });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(decompress(res.body, 'gzip').toString()).toBe(BIG_HTML);
  });

  it('passes zstdLevel through params — the only option Node zstd honors', async () => {
    // Regression pin for issue #6, portable across Node/zstd builds: output
    // bytes for a given level vary between builds (CI runs Node 26, where
    // small-input frames converge), so pin the OPTIONS the compressor
    // receives — spy on zlib.zstdCompress before a fresh module capture.
    const nodeRequire = createRequire(import.meta.url);
    const zlibExports = nodeRequire('node:zlib');
    const realZstdCompress = zlibExports.zstdCompress;
    const calls: Array<Record<string, unknown>> = [];
    zlibExports.zstdCompress = (...args: unknown[]) => {
      calls.push((args[1] ?? {}) as Record<string, unknown>);
      return (realZstdCompress as (...a: unknown[]) => void)(...args);
    };
    try {
      vi.resetModules();
      const { createBufferedCompressionHandler: createFreshHandler } =
        await import('../../src/dynamic-compression.js');
      const handler = createFreshHandler({ zstdLevel: 22 });
      const server = createServer((req, res) => {
        handler(req, res, () => {
          res.setHeader('content-type', 'text/html');
          res.end(BIG_HTML);
        });
      });
      servers.push(server);
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const { port } = server.address() as { port: number };

      const res = await new Promise<{
        contentEncoding: string | undefined;
        body: Buffer;
      }>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path: '/',
            method: 'GET',
            headers: { 'Accept-Encoding': 'zstd' },
          },
          (r) => {
            const chunks: Buffer[] = [];
            r.on('data', (c) => chunks.push(c));
            r.on('end', () =>
              resolve({
                contentEncoding: r.headers['content-encoding'],
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });

      expect(res.contentEncoding).toBe('zstd');
      expect(calls.length).toBe(1);
      const options = calls[0] ?? {};
      // The bug: `{ level: 22 }` — a key Node's one-shot API drops.
      expect(options).not.toHaveProperty('level');
      expect(options.params).toMatchObject({
        [zlib.constants.ZSTD_c_compressionLevel]: 22,
      });
      expect(zlib.zstdDecompressSync(res.body).toString()).toBe(BIG_HTML);
    } finally {
      zlibExports.zstdCompress = realZstdCompress;
      vi.resetModules();
    }
  });

  it('does not wrap HEAD requests', async () => {
    const rig = await startRig();
    const res = await rig.request(
      '/html',
      { 'Accept-Encoding': 'zstd' },
      'HEAD',
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
  });
});

describe('createBufferedCompressionHandler — commit semantics', () => {
  it('sets an exact Content-Length matching the compressed body', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', { 'Accept-Encoding': 'zstd' });
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(res.headers['transfer-encoding']).toBeUndefined();
  });

  it('preserves writeHead status, reason and custom headers', async () => {
    const rig = await startRig();
    const res = await rig.request('/html-wh', {
      'Accept-Encoding': 'br',
    });
    expect(res.status).toBe(201);
    expect(res.headers['x-custom']).toBe('yes');
    expect(res.headers['content-type']).toContain('text/html');
    expect(decompress(res.body, 'br').toString()).toBe(BIG_HTML);
  });

  it('preserves a statusCode-only flow (no writeHead)', async () => {
    const rig = await startRig();
    const res = await rig.request('/status201', {
      'Accept-Encoding': 'gzip',
    });
    expect(res.status).toBe(201);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(decompress(res.body, 'gzip').toString()).toBe(BIG_HTML);
  });

  it('merges a framework Vary without dropping it', async () => {
    const rig = await startRig();
    const res = await rig.request('/vary-custom', {
      'Accept-Encoding': 'br',
    });
    const vary = headerString(res.headers['vary']) ?? '';
    expect(vary).toContain('X-Custom');
    expect(vary).toContain('Accept-Encoding');
  });

  it('does not duplicate an existing Accept-Encoding Vary (case-insensitive)', async () => {
    const rig = await startRig();
    const res = await rig.request('/vary-dup', {
      'Accept-Encoding': 'br',
    });
    const vary = (headerString(res.headers['vary']) ?? '').toLowerCase();
    expect(vary.split('accept-encoding').length - 1).toBe(1);
  });

  it('adds Vary: Accept-Encoding on compressed responses', async () => {
    const rig = await startRig();
    const res = await rig.request('/html', { 'Accept-Encoding': 'zstd' });
    expect(headerString(res.headers['vary'])).toBe('Accept-Encoding');
  });

  it('buffers multiple writes (string+encoding, Buffer, end chunk) into one body', async () => {
    const rig = await startRig();
    const res = await rig.request('/multi-chunk', {
      'Accept-Encoding': 'zstd',
    });
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(decompress(res.body, 'zstd').toString()).toBe(
      'a'.repeat(500) + 'b'.repeat(500) + 'c'.repeat(500),
    );
  });

  it('fires the res.end callback after commit', async () => {
    const rig = await startRig();
    await rig.request('/cb', { 'Accept-Encoding': 'br' });
    expect(endCbFired).toBe(true);
  });

  it('treats flushHeaders as a no-op while buffering (Next.js SSR pattern)', async () => {
    const rig = await startRig();
    const res = await rig.request('/flush', { 'Accept-Encoding': 'br' });
    // If flushHeaders degraded the response, content-encoding would be absent.
    expect(res.headers['content-encoding']).toBe('br');
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(decompress(res.body, 'br').toString()).toBe(BIG_HTML);
  });

  it('survives a stray write after end() without corrupting the wire', async () => {
    const rig = await startRig();
    const res = await rig.request('/stray-write', {
      'Accept-Encoding': 'zstd',
    });
    expect(res.status).toBe(200);
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    const text = decompress(res.body, 'zstd').toString();
    expect(text).toBe(BIG_HTML);
    expect(text).not.toContain('STRAY');
  });

  it('survives a double end() with a single intact response', async () => {
    const rig = await startRig();
    const res = await rig.request('/double-end', {
      'Accept-Encoding': 'gzip',
    });
    expect(res.status).toBe(200);
    expect(decompress(res.body, 'gzip').toString()).toBe(BIG_HTML);
  });
});

describe('createBufferedCompressionHandler — guards', () => {
  it('leaves bodies below the threshold raw with an exact Content-Length', async () => {
    const rig = await startRig();
    const res = await rig.request('/tiny', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe(TINY_HTML);
    expect(Number(res.headers['content-length'])).toBe(TINY_HTML.length);
  });

  it('compresses a small body when the threshold is lowered to 0', async () => {
    const rig = await startRig({ threshold: 0 });
    const res = await rig.request('/compressible-small', {
      'Accept-Encoding': 'gzip',
    });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(decompress(res.body, 'gzip').toString()).toBe('a'.repeat(200));
  });

  it('degrades to raw passthrough above maxBufferedBytes', async () => {
    const rig = await startRig({ maxBufferedBytes: 256 });
    const res = await rig.request('/html', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe(BIG_HTML);
    expect(res.status).toBe(200);
  });

  it('never buffers text/event-stream', async () => {
    const rig = await startRig();
    const res = await rig.request('/sse', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe('data: hello\n\ndata: world\n\n');
  });

  it('never buffers RSC flight payloads (text/x-component)', async () => {
    const rig = await startRig();
    const res = await rig.request('/rsc', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe(BIG_HTML);
  });

  it('never buffers binary downloads (octet-stream)', async () => {
    const rig = await startRig();
    const res = await rig.request('/octet', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.equals(Buffer.from(BIG_HTML))).toBe(true);
  });

  it('does not double-compress a response the framework already encoded', async () => {
    const rig = await startRig();
    const gzipped = zlib.gzipSync(BIG_HTML);
    const res = await rig.request('/preset-ce', {
      'Accept-Encoding': 'zstd, gzip',
    });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.body.equals(gzipped)).toBe(true);
  });

  it('leaves 204 and 304 untouched', async () => {
    const rig = await startRig();
    const noContent = await rig.request('/nocontent', {
      'Accept-Encoding': 'zstd',
    });
    expect(noContent.status).toBe(204);
    expect(noContent.headers['content-encoding']).toBeUndefined();
    expect(noContent.body.length).toBe(0);

    const notModified = await rig.request('/notmodified', {
      'Accept-Encoding': 'zstd',
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers['etag']).toBe('"abc"');
    expect(notModified.headers['content-encoding']).toBeUndefined();
  });

  it('compresses 4xx HTML bodies and preserves the status', async () => {
    const rig = await startRig();
    const res = await rig.request('/nf-html', { 'Accept-Encoding': 'br' });
    expect(res.status).toBe(404);
    expect(res.headers['content-encoding']).toBe('br');
    expect(decompress(res.body, 'br').toString()).toBe(BIG_HTML);
  });

  it('compresses +json-suffixed content types', async () => {
    const rig = await startRig();
    const res = await rig.request('/ldjson', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(decompress(res.body, 'zstd').toString()).toContain('@type');
  });

  it('compresses JSON API responses', async () => {
    const rig = await startRig();
    const res = await rig.request('/json', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBe('zstd');
    const parsed = JSON.parse(decompress(res.body, 'zstd').toString());
    expect(parsed.data).toBe('x'.repeat(2048));
  });
});

describe('createBufferedCompressionHandler — response-shape tolerance', () => {
  it('stays raw with an exact Content-Length when no content-type is set', async () => {
    const rig = await startRig();
    const res = await rig.request('/no-ct', { 'Accept-Encoding': 'zstd' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['content-length']).toBe(String(BIG_HTML.length));
    expect(res.body.toString()).toBe(BIG_HTML);
  });

  it('compresses both documented writeHead forms', async () => {
    const rig = await startRig();
    const twoArg = await rig.request('/wh-2arg', {
      'Accept-Encoding': 'zstd, br',
    });
    expect(twoArg.status).toBe(200);
    // Server preference wins: zstd even though the client listed br too.
    expect(twoArg.headers['content-encoding']).toBe('zstd');
    expect(decompress(twoArg.body, 'zstd').toString()).toBe(BIG_HTML);

    const hdrsOnly = await rig.request('/wh-hdrs-only', {
      'Accept-Encoding': 'zstd',
    });
    expect(hdrsOnly.status).toBe(200);
    expect(hdrsOnly.headers['content-encoding']).toBe('zstd');
    expect(decompress(hdrsOnly.body, 'zstd').toString()).toBe(BIG_HTML);
  });

  it('degrades when writeHead carries a non-compressible type', async () => {
    const rig = await startRig();
    const res = await rig.request('/wh-sse', { 'Accept-Encoding': 'zstd' });
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toContain('text/event-stream');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe('data: a\n\ndata: b\n\n');
  });

  it('preserves the reason phrase committed through degrade', async () => {
    const rig = await startRig();
    const res = await rig.request('/wh-sse-reason', {
      'Accept-Encoding': 'zstd',
    });
    expect(res.status).toBe(200);
    expect(res.statusMessage).toBe('Streaming Not Started');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe('data: b\n\n');
  });

  it('treats res.end(callback) as a callback, never body content', async () => {
    const rig = await startRig();
    endCbOnlyFired = false;
    const res = await rig.request('/end-cb', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBe('zstd');
    // Regression: the callback used to be stringified into the compressed body.
    expect(decompress(res.body, 'zstd').toString()).toBe(BIG_HTML);
    expect(endCbOnlyFired).toBe(true);
  });

  it('fires res.write(chunk, callback) and buffers the encoded end chunk', async () => {
    const rig = await startRig();
    writeCbFired = false;
    const res = await rig.request('/write-cb', { 'Accept-Encoding': 'zstd' });
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(decompress(res.body, 'zstd').toString()).toBe(BIG_HTML);
    expect(writeCbFired).toBe(true);
  });

  it('buffers ArrayBuffer and non-string chunks', async () => {
    const rig = await startRig();
    const res = await rig.request('/weird-chunks', {
      'Accept-Encoding': 'zstd',
    });
    expect(res.headers['content-encoding']).toBe('zstd');
    expect(decompress(res.body, 'zstd').toString()).toBe(
      'a'.repeat(2000) + 'b'.repeat(2000) + '42',
    );
  });

  it('degrades at end() when the final chunk crosses the cap', async () => {
    const rig = await startRig({ maxBufferedBytes: 256 });
    const res = await rig.request('/end-single-big', {
      'Accept-Encoding': 'zstd',
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe(BIG_HTML);
  });

  it('destroys the response when an out-of-range status is committed', async () => {
    const rig = await startRig();
    // Node rejects the invalid status when the buffered commit finally writes
    // the headers; the wrapper must destroy the response, not corrupt it.
    await expect(
      rig.request('/wh-bad-status', { 'Accept-Encoding': 'zstd' }),
    ).rejects.toThrow();
  });

  it('destroys the response when an out-of-range status degrades', async () => {
    const rig = await startRig();
    await expect(
      rig.request('/wh-bad-status-sse', { 'Accept-Encoding': 'zstd' }),
    ).rejects.toThrow();
  });
});
