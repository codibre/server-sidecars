import type { IncomingMessage, ServerResponse } from 'node:http';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

import {
  getContentEncodingHeader,
  negotiateEncodingOrder,
} from './accept-encoding.js';
import {
  DYNAMIC_COMPRESSIBLE_CONTENT_TYPES,
  DYNAMIC_COMPRESSIBLE_CONTENT_TYPE_SUFFIXES,
  DYNAMIC_COMPRESSION_ORDER,
  DEFAULT_DYNAMIC_BROTLI_QUALITY,
  DEFAULT_DYNAMIC_GZIP_LEVEL,
  DEFAULT_DYNAMIC_MAX_BUFFERED_BYTES,
  DEFAULT_DYNAMIC_THRESHOLD_BYTES,
  DEFAULT_DYNAMIC_ZSTD_LEVEL,
} from './constants.js';
import { isZstdSupported } from './precompress-static-assets.js';
import type { CompressionAlgorithm } from './types.js';

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

// Statuses that never carry a compressible body (mirrors the repo's
// named-HTTP-status convention in sidecar-handler.ts / start-server.ts).
const HTTP_STATUS_OK = 200;
const HTTP_STATUS_NO_CONTENT = 204;
const HTTP_STATUS_NOT_MODIFIED = 304;

type ZlibWithZstd = typeof zlib & {
  zstdCompress?: (
    buf: Buffer,
    options: { params?: Record<number, number> },
    cb: (err: Error | null, compressed: Buffer) => void,
  ) => void;
};

const zlibMaybe = zlib as ZlibWithZstd;
const zstdCompressAsync = zlibMaybe.zstdCompress
  ? (promisify(zlibMaybe.zstdCompress) as (
      buf: Buffer,
      options: { params?: Record<number, number> },
    ) => Promise<Buffer>)
  : null;

export interface BufferedCompressionOptions {
  /**
   * Algorithms to offer, in server-preference order (default:
   * `DYNAMIC_COMPRESSION_ORDER` — zstd → brotli → gzip). `zstd` is dropped
   * automatically when the runtime lacks it. Unlike the static sidecar path,
   * dynamic compression costs CPU per response, so the SERVER picks among the
   * encodings the client accepts (q=0 still rejects); client q-values only
   * gate acceptance, they do not order the choice.
   */
  algorithms?: CompressionAlgorithm[];
  /** Skip bodies smaller than this (default 1024 — same tradeoff as build). */
  threshold?: number;
  /**
   * Hard cap on buffered bytes; responses above it degrade to raw passthrough
   * (headers commit uncompressed, remainder streams natively). Default 2 MiB.
   */
  maxBufferedBytes?: number;
  gzipLevel?: number;
  brotliQuality?: number;
  zstdLevel?: number;
}

/** Connect/Express-style continuation, same shape as the static handler. */
export type CompressionNextFunction = (err?: unknown) => void;

type Headers = Record<string, string | string[]>;

function isCompressibleContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const base = contentType.split(';')[0].trim().toLowerCase();
  if (DYNAMIC_COMPRESSIBLE_CONTENT_TYPES.includes(base)) {
    return true;
  }
  return DYNAMIC_COMPRESSIBLE_CONTENT_TYPE_SUFFIXES.some((suffix) =>
    base.endsWith(suffix),
  );
}

function mergeVary(existing: string | string[] | undefined): string {
  const parts = Array.isArray(existing)
    ? existing.map(String)
    : existing !== undefined
      ? [String(existing)]
      : [];
  const joined = parts.join(', ');
  if (!joined) {
    return 'Accept-Encoding';
  }
  const hasAcceptEncoding = joined
    .split(',')
    .some((part) => part.trim().toLowerCase() === 'accept-encoding');
  return hasAcceptEncoding ? joined : `${joined}, Accept-Encoding`;
}

function toBuffer(chunk: unknown, encoding?: string): Buffer {
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (typeof chunk === 'string') {
    // res.write's encoding is a free-form string at runtime; Buffer.from
    // only types it as BufferEncoding, and an invalid one throws at commit —
    // which the commit path already treats as "send raw".
    return Buffer.from(chunk, (encoding ?? 'utf8') as BufferEncoding);
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (chunk instanceof ArrayBuffer) {
    return Buffer.from(chunk);
  }
  return Buffer.from(String(chunk));
}

function headerToString(value: string | string[]): string {
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function normalizeKeys(headers: Headers): Headers {
  const normalized: Headers = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

async function compressBuffer(
  algorithm: CompressionAlgorithm,
  contents: Buffer,
  levels: { gzipLevel: number; brotliQuality: number; zstdLevel: number },
): Promise<Buffer | null> {
  switch (algorithm) {
    case 'gzip':
      return await gzipAsync(contents, { level: levels.gzipLevel });
    case 'brotli':
      return await brotliCompressAsync(contents, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: levels.brotliQuality,
        },
      });
    case 'zstd':
      if (!zstdCompressAsync) {
        return null;
      }
      // Node's one-shot zstd API ignores a top-level `{ level }` (it silently
      // compresses at the built-in default); the level must go through
      // `params` + ZSTD_c_compressionLevel — same shape as the build side.
      return await zstdCompressAsync(contents, {
        params: {
          [zlib.constants.ZSTD_c_compressionLevel]: levels.zstdLevel,
        },
      });
    default:
      return null;
  }
}

/**
 * MVP dynamic compression for the node:http flavor: buffers each response
 * body, compresses it once at `res.end` and commits with an exact
 * `Content-Length` — no chunked encoding, no flush-policy guessing. Streaming
 * compression (flush-per-chunk) is a planned follow-up; this mode trades
 * time-to-first-byte for simplicity and bounded memory (`maxBufferedBytes`).
 *
 * Mount it AFTER the static sidecar handler so pre-compressed assets are
 * never re-compressed:
 *
 * ```js
 * createServer((req, res) => {
 *   serveSidecars(req, res, () => {
 *     compressDynamic(req, res, () => handle(req, res));
 *   });
 * });
 * ```
 *
 * Compatibility notes:
 * - `HEAD` requests and clients that accept no offered encoding pass through
 *   untouched (zero overhead).
 * - Never-ending or binary responses (`text/event-stream`, `octet-stream`,
 *   images, RSC flight payloads) degrade to raw passthrough as soon as their
 *   content-type is known — buffering them would hang or waste memory.
 * - Responses above `maxBufferedBytes` degrade mid-stream to raw passthrough.
 * - `res.flushHeaders()` is a no-op while buffering (Next.js calls it on the
 *   first streamed chunk of every SSR page); headers commit at `res.end()`
 *   with the final encoding.
 * - `Vary: Accept-Encoding` is added when a body is compressed; uncompressed
 *   guard commits stay Vary-free because the decision is not encoding-driven.
 */
export function createBufferedCompressionHandler(
  options: BufferedCompressionOptions = {},
): (
  req: IncomingMessage,
  res: ServerResponse,
  next: CompressionNextFunction,
) => void {
  const offered = (options.algorithms ?? DYNAMIC_COMPRESSION_ORDER).filter(
    (algorithm) => algorithm !== 'zstd' || isZstdSupported(),
  );
  const threshold = options.threshold ?? DEFAULT_DYNAMIC_THRESHOLD_BYTES;
  const maxBufferedBytes =
    options.maxBufferedBytes ?? DEFAULT_DYNAMIC_MAX_BUFFERED_BYTES;
  const levels = {
    gzipLevel: options.gzipLevel ?? DEFAULT_DYNAMIC_GZIP_LEVEL,
    brotliQuality: options.brotliQuality ?? DEFAULT_DYNAMIC_BROTLI_QUALITY,
    zstdLevel: options.zstdLevel ?? DEFAULT_DYNAMIC_ZSTD_LEVEL,
  };

  return (req, res, next) => {
    if (req.method === 'HEAD') {
      next();
      return;
    }

    const acceptHeader = req.headers['accept-encoding'];
    const acceptEncoding = Array.isArray(acceptHeader)
      ? acceptHeader.join(', ')
      : acceptHeader;
    const accepted = negotiateEncodingOrder(acceptEncoding, offered);
    const algorithm = offered.find((candidate) => accepted.includes(candidate));
    if (!algorithm) {
      next();
      return;
    }

    const origWriteHead = res.writeHead.bind(res);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origFlushHeaders = res.flushHeaders.bind(res);
    const origSetHeader = res.setHeader.bind(res);

    let capturedStatus: number | undefined;
    let capturedReason: string | undefined;
    let capturedHeaders: Headers = {};
    let sawWriteHead = false;
    let degraded = false;
    let committed = false;
    let ending = false;
    const bufferedChunks: Buffer[] = [];
    let bufferedBytes = 0;

    const currentContentType = (): string | undefined => {
      const captured = capturedHeaders['content-type'];
      if (captured !== undefined) {
        return headerToString(captured);
      }
      const staged = res.getHeader('content-type');
      return staged !== undefined
        ? headerToString(staged as string)
        : undefined;
    };

    const baseHeaders = (): Headers => ({
      ...normalizeKeys(res.getHeaders() as Headers),
      ...capturedHeaders,
    });

    /**
     * Switch to raw passthrough. Commits the captured headers uncompressed
     * (when writeHead was seen) and flushes anything buffered so far; every
     * patched method then forwards natively.
     */
    const degradeNow = (): void => {
      if (degraded) {
        return;
      }
      degraded = true;
      try {
        if (sawWriteHead && !res.headersSent) {
          const merged = baseHeaders();
          if (capturedReason !== undefined) {
            origWriteHead(
              capturedStatus ?? res.statusCode,
              capturedReason,
              merged,
            );
          } else {
            origWriteHead(capturedStatus ?? res.statusCode, merged);
          }
        }
        for (const chunk of bufferedChunks) {
          origWrite(chunk);
        }
        bufferedChunks.length = 0;
        bufferedBytes = 0;
      } catch {
        if (!res.destroyed && !res.writableEnded) {
          res.destroy();
        }
      }
    };

    const commitHeaders = (
      payload: Buffer,
      encoding: string | undefined,
      callback: (() => void) | undefined,
    ): void => {
      if (committed) {
        return;
      }
      committed = true;
      try {
        const status = capturedStatus ?? res.statusCode;
        const merged = baseHeaders();
        const bodyExpected =
          status >= HTTP_STATUS_OK &&
          status !== HTTP_STATUS_NO_CONTENT &&
          status !== HTTP_STATUS_NOT_MODIFIED;

        if (encoding !== undefined) {
          merged['content-encoding'] = encoding;
          merged['content-length'] = String(payload.length);
          // A framework-staged `Transfer-Encoding: chunked` would win over
          // Content-Length per RFC 9112 and strand the client: the buffered
          // commit replaces chunked framing, so drop the stale header.
          delete merged['transfer-encoding'];
          merged['vary'] = mergeVary(merged['vary']);
        } else if (
          bodyExpected &&
          merged['content-length'] === undefined &&
          merged['transfer-encoding'] === undefined
        ) {
          // The whole body is buffered: an exact Content-Length is free and
          // keeps the connection out of chunked encoding.
          merged['content-length'] = String(payload.length);
        }

        // ALWAYS commit through the real writeHead — even when the framework
        // never called it. Node's implicit-header path (`_implicitHeader`)
        // invokes `this.writeHead`, which this wrapper captures instead of
        // forwarding; relying on the implicit path would write the body
        // without a status line.
        if (capturedReason !== undefined) {
          origWriteHead(status, capturedReason, merged);
        } else {
          origWriteHead(status, merged);
        }
        if (payload.length > 0) {
          origWrite(payload);
        }
        origEnd();
        callback?.();
      } catch {
        if (!res.destroyed && !res.writableEnded) {
          res.destroy();
        }
        callback?.();
      }
    };

    const commitBuffered = async (
      callback: (() => void) | undefined,
    ): Promise<void> => {
      const raw = Buffer.concat(bufferedChunks);
      bufferedChunks.length = 0;

      const status = capturedStatus ?? res.statusCode;
      const existingEncoding =
        capturedHeaders['content-encoding'] ??
        res.getHeader('content-encoding');
      const guardsPass =
        status >= HTTP_STATUS_OK &&
        status !== HTTP_STATUS_NO_CONTENT &&
        status !== HTTP_STATUS_NOT_MODIFIED &&
        existingEncoding === undefined &&
        isCompressibleContentType(currentContentType()) &&
        raw.length >= threshold;

      let payload: Buffer = raw;
      let encoding: string | undefined;
      if (guardsPass) {
        try {
          const compressed = await compressBuffer(algorithm, raw, levels);
          if (compressed && compressed.length < raw.length) {
            payload = compressed;
            encoding = getContentEncodingHeader(algorithm);
          }
        } catch {
          // Compression failed (or runtime lacks the algorithm): send raw.
        }
      }
      commitHeaders(payload, encoding, callback);
    };

    res.writeHead = (...args: unknown[]) => {
      if (degraded) {
        return (origWriteHead as (...a: unknown[]) => ServerResponse)(...args);
      }
      const [first, second, third] = args;
      let status: number | undefined;
      let reason: string | undefined;
      let headers: Headers | undefined;
      if (typeof first === 'number') {
        status = first;
        if (typeof second === 'string') {
          reason = second;
          if (third && typeof third === 'object') {
            headers = third as Headers;
          }
        } else if (second && typeof second === 'object') {
          headers = second as Headers;
        }
      } else if (first && typeof first === 'object') {
        headers = first as Headers;
      }
      if (status !== undefined) {
        capturedStatus = status;
      }
      if (reason !== undefined) {
        capturedReason = reason;
      }
      if (headers) {
        capturedHeaders = { ...capturedHeaders, ...normalizeKeys(headers) };
      }
      sawWriteHead = true;
      if (!isCompressibleContentType(currentContentType())) {
        degradeNow();
      }
      return res;
    };

    res.flushHeaders = () => {
      if (degraded || committed) {
        origFlushHeaders();
        return;
      }
      // Buffered mode deliberately holds the whole body, so an early header
      // flush cannot be honored without committing to an encoding decision
      // that has not been made yet. Headers go out at res.end() with the
      // final Content-Encoding/Content-Length instead.
      //
      // This MUST be a no-op and not a degrade-to-raw: Next.js calls
      // res.flushHeaders() on the first streamed chunk of every App Router
      // SSR response (pipe-readable.js), so degrading here would disable
      // dynamic compression for all Next HTML pages — the primary target.
    };

    res.setHeader = (name: string, value: unknown) => {
      const result = (
        origSetHeader as (n: string, v: unknown) => ServerResponse
      )(name, value);
      if (
        !degraded &&
        String(name).toLowerCase() === 'content-type' &&
        !isCompressibleContentType(String(value))
      ) {
        degradeNow();
      }
      return result;
    };

    res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
      const cb =
        typeof encoding === 'function'
          ? (encoding as () => void)
          : (callback as (() => void) | undefined);
      if (degraded || committed) {
        return (origWrite as (...a: unknown[]) => boolean)(
          chunk,
          encoding,
          callback,
        );
      }
      if (ending) {
        // Stray write after end(): the body is final and the commit is in
        // flight. Vanilla Node would emit ERR_STREAM_WRITE_AFTER_END here,
        // but forwarding natively would trigger Node's implicit writeHead —
        // which this wrapper captures instead of forwarding — and put body
        // bytes on the wire without a status line. Swallow instead: the
        // response stays intact and the client never sees a corrupt frame.
        cb?.();
        return true;
      }
      const buf = toBuffer(
        chunk,
        typeof encoding === 'string' ? encoding : undefined,
      );
      bufferedChunks.push(buf);
      bufferedBytes += buf.length;
      if (bufferedBytes > maxBufferedBytes) {
        // Over the cap: commit raw and flush everything buffered (this chunk
        // included) so the response completes uncompressed instead of
        // pinning unbounded memory.
        degradeNow();
      }
      cb?.();
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown) => {
      if (degraded || committed) {
        return (origEnd as (...a: unknown[]) => ServerResponse)(
          chunk,
          encoding,
          callback,
        );
      }
      const cb =
        typeof chunk === 'function'
          ? (chunk as () => void)
          : typeof encoding === 'function'
            ? (encoding as () => void)
            : (callback as (() => void) | undefined);
      if (ending) {
        // Double end() — a framework bug. Don't re-enter the commit; just
        // fire the callback like a no-op end would.
        cb?.();
        return res;
      }
      ending = true;
      // `chunk != null && typeof chunk !== 'function'`: res.end(callback) is
      // the chunk-as-function form — the function was already extracted into
      // `cb` above and must NOT be stringified into the body by toBuffer.
      if (chunk != null && typeof chunk !== 'function') {
        const buf = toBuffer(
          chunk,
          typeof encoding === 'string' ? encoding : undefined,
        );
        bufferedChunks.push(buf);
        bufferedBytes += buf.length;
      }
      if (bufferedBytes > maxBufferedBytes) {
        // degradeNow() flushes every buffered chunk — including the final
        // one just pushed — then we end natively (no double write).
        degradeNow();
        return (origEnd as (...a: unknown[]) => ServerResponse)(cb);
      }
      void commitBuffered(cb);
      return res;
    }) as typeof res.end;

    next();
  };
}
