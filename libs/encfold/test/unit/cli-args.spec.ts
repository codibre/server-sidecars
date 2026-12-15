import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseArgv } from '../../src/cli-args.js';

describe('parseArgv', () => {
  it('postbuild defaults to cwd/.next and fails on empty', () => {
    const opts = parseArgv(['postbuild']);
    expect(opts).not.toBe('help');
    if (opts === 'help') {
      return;
    }
    expect(opts.command).toBe('postbuild');
    expect(opts.distDir).toBe(path.resolve('.next'));
    expect(opts.failOnEmpty).toBe(true);
  });

  it('precompress does not fail on empty by default', () => {
    const opts = parseArgv(['precompress', '--dist-dir', '/tmp/out']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.command).toBe('precompress');
    expect(opts.failOnEmpty).toBe(false);
    expect(opts.distDir).toBe(path.resolve('/tmp/out'));
  });

  it('honors --allow-empty on postbuild', () => {
    const opts = parseArgv(['postbuild', '--allow-empty']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.failOnEmpty).toBe(false);
  });

  it('returns help for --help', () => {
    expect(parseArgv(['--help'])).toBe('help');
    expect(parseArgv(['postbuild', '-h'])).toBe('help');
  });

  it('parses --threshold on postbuild', () => {
    const opts = parseArgv(['postbuild', '--threshold', '0']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.precompress.threshold).toBe(0);
  });

  it('rejects unknown flags', () => {
    expect(() => parseArgv(['postbuild', '--nope'])).toThrow(/Unknown option/);
  });
});
