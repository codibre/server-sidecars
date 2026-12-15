import { describe, expect, it } from 'vitest';

import {
  negotiateEncodingOrder,
  pickPrecompressedVariant,
} from '../../src/accept-encoding.js';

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
});

describe('pickPrecompressedVariant', () => {
  it('chooses brotli sidecar when present', () => {
    const exists = (p: string) => p.endsWith('.br');
    expect(
      pickPrecompressedVariant('gzip, br', '/tmp/chunk.js', exists, [
        'brotli',
        'gzip',
      ]),
    ).toBe('brotli');
  });
});
