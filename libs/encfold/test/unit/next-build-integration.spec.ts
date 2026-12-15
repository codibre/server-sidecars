import { describe, expect, it } from 'vitest';

import {
  ENCFOLD_POSTBUILD_COMMAND,
  withEncfold,
} from '../../src/next/build-integration.js';

describe('withEncfold', () => {
  it('defaults compress to false', () => {
    expect(withEncfold({ basePath: '/app' })).toEqual({
      basePath: '/app',
      compress: false,
    });
  });

  it('does not override explicit compress', () => {
    expect(withEncfold({ compress: true })).toEqual({ compress: true });
  });
});

describe('ENCFOLD_POSTBUILD_COMMAND', () => {
  it('is the postbuild cli invocation', () => {
    expect(ENCFOLD_POSTBUILD_COMMAND).toBe('encfold postbuild');
  });
});
