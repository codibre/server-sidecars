#!/usr/bin/env node
import path from 'node:path';

import { precompressStaticAssets } from './precompress-static-assets.js';

function parseArgs(argv: string[]): { distDir: string } {
  let distDir = '.next';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dist-dir' || argv[i] === '--distDir') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing value for --dist-dir');
      }
      distDir = next;
      i++;
    }
  }
  return { distDir: path.resolve(distDir) };
}

const { distDir } = parseArgs(process.argv.slice(2));

const result = await precompressStaticAssets({ distDir });
console.log(
  `encfold: ${result.files} files → ${result.sidecars} sidecars (${result.bytesSaved} bytes saved) under ${path.join(distDir, 'static')}`,
);
