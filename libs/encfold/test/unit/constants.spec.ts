import { describe, expect, it } from 'vitest';

import { isPrecompressibleFile } from '../../src/constants.js';

describe('isPrecompressibleFile', () => {
  it('rejects extensionless paths', () => {
    expect(isPrecompressibleFile('/static/chunk')).toBe(false);
  });

  it('rejects existing sidecar extensions', () => {
    expect(isPrecompressibleFile('/static/chunk.js.br')).toBe(false);
    expect(isPrecompressibleFile('/static/chunk.js.gz')).toBe(false);
    expect(isPrecompressibleFile('/static/chunk.js.zst')).toBe(false);
  });

  it('accepts compressible static extensions', () => {
    expect(isPrecompressibleFile('/static/app.JS')).toBe(true);
    expect(isPrecompressibleFile('/static/styles.css')).toBe(true);
  });
});
