import { describe, expect, it } from 'vitest';

import {
  negotiateEncodingOrder,
  parseAcceptEncoding,
  pickPrecompressedVariant,
} from '../../src/accept-encoding.js';

describe('parseAcceptEncoding', () => {
  it('skips empty comma segments', () => {
    expect(parseAcceptEncoding('gzip,, br')).toEqual([
      { token: 'gzip', quality: 1 },
      { token: 'br', quality: 1 },
    ]);
  });
});

describe('negotiateEncodingOrder', () => {
  it('prefers zstd when client asks for it first', () => {
    expect(
      negotiateEncodingOrder('zstd, br, gzip', ['brotli', 'zstd', 'gzip']),
    ).toEqual(['zstd', 'brotli', 'gzip']);
  });

  it('ignores encodings with q=0', () => {
    expect(negotiateEncodingOrder('br;q=0, gzip', ['brotli', 'gzip'])).toEqual([
      'gzip',
    ]);
  });

  it('honors * wildcard against offered algorithms', () => {
    expect(negotiateEncodingOrder('*', ['brotli', 'zstd', 'gzip'])).toEqual([
      'brotli',
      'zstd',
      'gzip',
    ]);
  });

  it('prefers higher q-values', () => {
    expect(
      negotiateEncodingOrder('br;q=1, gzip;q=0.5', ['brotli', 'gzip']),
    ).toEqual(['brotli', 'gzip']);
  });
});

describe('pickPrecompressedVariant', () => {
  const allSidecars = (p: string) =>
    p.endsWith('.br') || p.endsWith('.zst') || p.endsWith('.gz');
  const serverOrder = ['brotli', 'zstd', 'gzip'] as const;

  it('chooses brotli sidecar when present', () => {
    const exists = (p: string) => p.endsWith('.br');
    expect(
      pickPrecompressedVariant('gzip, br', '/tmp/chunk.js', exists, [
        'brotli',
        'gzip',
      ]),
    ).toBe('brotli');
  });

  it('uses server sidecar order for * (brotli → zstd → gzip)', () => {
    expect(
      pickPrecompressedVariant('*', '/tmp/chunk.js', allSidecars, [
        ...serverOrder,
      ]),
    ).toBe('brotli');
  });

  it('follows client token order when q is equal (not server order)', () => {
    expect(
      pickPrecompressedVariant('gzip, br, zstd', '/tmp/chunk.js', allSidecars, [
        ...serverOrder,
      ]),
    ).toBe('gzip');
  });
});
