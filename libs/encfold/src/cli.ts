#!/usr/bin/env node
import path from 'node:path';

import { cliHelpText, parseArgv, type CliRunOptions } from './cli-args.js';
import { precompressStaticAssets } from './precompress-static-assets.js';

function formatResult(
  distDir: string,
  files: number,
  sidecars: number,
  bytesSaved: number,
): string {
  return `encfold: ${files} files → ${sidecars} sidecars (${bytesSaved} bytes saved) under ${path.join(distDir, 'static')}`;
}

const DEFAULT_PORT = 3000;

/**
 * `encfold next-start` — transparent drop-in for `next start`: boots the
 * consumer's Next.js app with sidecar serving wired in front of
 * `/_next/static`. Loaded dynamically so the bin never requires Next.js
 * unless this command runs.
 */
async function runNextStart(options: CliRunOptions): Promise<void> {
  const { startNextWithSidecars } = await import('./next/start-server.js');
  const running = await startNextWithSidecars({
    appDir: options.dir ?? process.cwd(),
    basePath: options.basePath,
    port: options.port ?? Number(process.env.PORT ?? DEFAULT_PORT),
    hostname: options.hostname ?? process.env.HOSTNAME ?? '0.0.0.0',
    dynamicCompression: options.dynamicCompression,
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      running.close().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }

  console.log(
    `encfold next-start: listening on http://${running.address}:${running.port} — serving ${running.staticUrlPrefix}/* via sidecars`,
  );
}

async function main(): Promise<void> {
  let options: CliRunOptions;
  try {
    const parsed = parseArgv(process.argv.slice(2));
    if (parsed === 'help') {
      console.log(cliHelpText());
      return;
    }
    options = parsed;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`encfold: ${message}`);
    console.error('Run encfold --help for usage.');
    process.exit(1);
  }

  if (options.command === 'next-start') {
    try {
      await runNextStart(options);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`encfold: ${message}`);
      process.exit(1);
    }
    return;
  }

  const result = await precompressStaticAssets({
    ...options.precompress,
    distDir: options.distDir,
  });

  if (result.files === 0 && options.failOnEmpty) {
    console.error(
      `encfold: no compressible files under ${path.join(options.distDir, 'static')} — was next build run?`,
    );
    process.exit(1);
  }

  console.log(
    formatResult(
      options.distDir,
      result.files,
      result.sidecars,
      result.bytesSaved,
    ),
  );
}

await main();
