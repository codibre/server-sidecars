import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { cliHelpText, parseArgv } from '../../src/cli-args.js';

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

  it('parses --no-prune as pruneWorseThanGzip: false', () => {
    const opts = parseArgv(['postbuild', '--no-prune']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.precompress.pruneWorseThanGzip).toBe(false);
  });

  it('leaves pruneWorseThanGzip unset by default', () => {
    const opts = parseArgv(['precompress', '--dist-dir', '/tmp/out']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    // Unset means "precompress decides" — the API default is true (prune).
    expect(opts.precompress.pruneWorseThanGzip).toBeUndefined();
  });

  it('documents --no-prune in the help text', () => {
    expect(cliHelpText()).toContain('--no-prune');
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

  it('rejects unexpected positional arguments', () => {
    expect(() => parseArgv(['postbuild', 'stray'])).toThrow(
      /Unexpected argument: stray/,
    );
  });

  it('defaults to the precompress command with bare flags', () => {
    const opts = parseArgv(['--dist-dir', '/tmp/out']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.command).toBe('precompress');
    expect(opts.distDir).toBe(path.resolve('/tmp/out'));
    expect(opts.failOnEmpty).toBe(false);
  });
});

describe('parseArgv next-start', () => {
  it('defaults dir to cwd and leaves port/hostname to runtime env', () => {
    const opts = parseArgv(['next-start']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.command).toBe('next-start');
    expect(opts.dir).toBe(process.cwd());
    expect(opts.basePath).toBeUndefined();
    expect(opts.port).toBeUndefined();
    expect(opts.hostname).toBeUndefined();
    expect(opts.dynamicCompression).toBeUndefined();
  });

  it('parses --no-dynamic-compression as dynamicCompression: false', () => {
    const opts = parseArgv(['next-start', '--no-dynamic-compression']);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.command).toBe('next-start');
    expect(opts.dynamicCompression).toBe(false);
  });

  it('parses --dir/--base-path/--port/--hostname', () => {
    const opts = parseArgv([
      'next-start',
      '--dir',
      '/tmp/app',
      '--base-path',
      '/gestor',
      '--port',
      '4321',
      '--hostname',
      '127.0.0.1',
    ]);
    if (opts === 'help') {
      throw new Error('unexpected help');
    }
    expect(opts.command).toBe('next-start');
    expect(opts.dir).toBe('/tmp/app');
    expect(opts.basePath).toBe('/gestor');
    expect(opts.port).toBe(4321);
    expect(opts.hostname).toBe('127.0.0.1');
  });

  it('rejects a non-numeric --port', () => {
    expect(() => parseArgv(['next-start', '--port', 'abc'])).toThrow(
      /--port must be a number/,
    );
  });

  it('rejects missing flag values', () => {
    expect(() => parseArgv(['next-start', '--port'])).toThrow(
      /Missing value for --port/,
    );
    expect(() => parseArgv(['next-start', '--dir'])).toThrow(
      /Missing value for --dir/,
    );
    expect(() => parseArgv(['next-start', '--base-path'])).toThrow(
      /Missing value for --base-path/,
    );
    expect(() => parseArgv(['next-start', '--hostname'])).toThrow(
      /Missing value for --hostname/,
    );
    expect(() => parseArgv(['postbuild', '--dist-dir'])).toThrow(
      /Missing value for --dist-dir/,
    );
    expect(() => parseArgv(['postbuild', '--threshold'])).toThrow(
      /Missing value for --threshold/,
    );
  });

  it('documents next-start in the help text', () => {
    expect(cliHelpText()).toContain('encfold next-start');
  });

  it('documents --no-dynamic-compression in the help text', () => {
    expect(cliHelpText()).toContain('--no-dynamic-compression');
  });
});
