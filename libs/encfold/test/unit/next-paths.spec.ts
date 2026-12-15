import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolveNextEncfoldPaths } from '../../src/next/paths.js';

describe('resolveNextEncfoldPaths', () => {
  it('uses basePath in the static URL prefix', () => {
    const paths = resolveNextEncfoldPaths({
      appDir: '/app',
      basePath: '/gestor',
    });

    expect(paths.staticUrlPrefix).toBe('/gestor/_next/static');
    expect(paths.staticRoot).toBe(path.resolve('/app', '.next', 'static'));
    expect(paths.distDir).toBe(path.resolve('/app', '.next'));
  });

  it('defaults to root static URL without basePath', () => {
    expect(resolveNextEncfoldPaths({ appDir: '/app' }).staticUrlPrefix).toBe(
      '/_next/static',
    );
  });

  it('treats slash-only basePath as root', () => {
    expect(
      resolveNextEncfoldPaths({ appDir: '/app', basePath: '///' })
        .staticUrlPrefix,
    ).toBe('/_next/static');
  });
});
