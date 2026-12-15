#!/usr/bin/env node
import path from 'node:path';

import { cliHelpText, parseArgv } from './cli-args.js';
import { precompressStaticAssets } from './precompress-static-assets.js';

function formatResult(
  distDir: string,
  files: number,
  sidecars: number,
  bytesSaved: number,
): string {
  return `encfold: ${files} files → ${sidecars} sidecars (${bytesSaved} bytes saved) under ${path.join(distDir, 'static')}`;
}

async function main(): Promise<void> {
  let options;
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
