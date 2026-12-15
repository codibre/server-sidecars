import {
  CONTENT_ENCODING_NAMES,
  PRECOMPRESSED_EXTENSIONS,
} from './constants.js';
import type { CompressionAlgorithm } from './types.js';

interface EncodingCandidate {
  token: string;
  quality: number;
}

/**
 * Parse `Accept-Encoding` with RFC 9110 quality values (`q=0` rejects).
 */
export function parseAcceptEncoding(
  header: string | undefined,
): EncodingCandidate[] {
  if (!header?.trim()) {
    return [];
  }

  const candidates: EncodingCandidate[] = [];

  for (const part of header.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const [tokenRaw, ...params] = trimmed.split(';').map((s) => s.trim());
    const token = tokenRaw.toLowerCase();
    let quality = 1;
    for (const param of params) {
      const [key, value] = param.split('=').map((s) => s.trim());
      if (key === 'q' && value !== undefined) {
        quality = Number.parseFloat(value);
      }
    }
    if (Number.isNaN(quality) || quality === 0) {
      continue;
    }
    candidates.push({ token, quality });
  }

  candidates.sort((a, b) => b.quality - a.quality);
  return candidates;
}

function tokenToAlgorithm(token: string): CompressionAlgorithm | null {
  if (token === 'gzip') {
    return 'gzip';
  }
  if (token === 'br') {
    return 'brotli';
  }
  if (token === 'zstd') {
    return 'zstd';
  }
  return null;
}

/**
 * Pick algorithms the client accepts, in preference order, intersected with `offered`.
 */
export function negotiateEncodingOrder(
  acceptEncodingHeader: string | undefined,
  offered: CompressionAlgorithm[],
): CompressionAlgorithm[] {
  const offeredSet = new Set(offered);
  const parsed = parseAcceptEncoding(acceptEncodingHeader);
  const ordered: CompressionAlgorithm[] = [];

  for (const { token } of parsed) {
    if (token === '*') {
      for (const algorithm of offered) {
        if (!ordered.includes(algorithm)) {
          ordered.push(algorithm);
        }
      }
      continue;
    }
    const algorithm = tokenToAlgorithm(token);
    if (
      algorithm &&
      offeredSet.has(algorithm) &&
      !ordered.includes(algorithm)
    ) {
      ordered.push(algorithm);
    }
  }

  return ordered;
}

export function pickPrecompressedVariant(
  acceptEncodingHeader: string | undefined,
  absoluteFilePath: string,
  sidecarExists: (path: string) => boolean,
  sidecarOrder: CompressionAlgorithm[],
): CompressionAlgorithm | null {
  for (const algorithm of negotiateEncodingOrder(
    acceptEncodingHeader,
    sidecarOrder,
  )) {
    if (sidecarExists(absoluteFilePath + PRECOMPRESSED_EXTENSIONS[algorithm])) {
      return algorithm;
    }
  }
  return null;
}

export function getContentEncodingHeader(
  algorithm: CompressionAlgorithm,
): string {
  return CONTENT_ENCODING_NAMES[algorithm];
}
