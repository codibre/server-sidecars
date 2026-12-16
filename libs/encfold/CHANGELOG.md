# Changelog

## [0.3.0](https://github.com/codibre/server-sidecars/compare/encfold%400.2.0...encfold%400.3.0) (2026-12-16)

### Features

* **encfold:** buffered dynamic compression handler (zstd/brotli/gzip) ([c801538](https://github.com/codibre/server-sidecars/commit/c80153876dfbb298a31a4719024685fe2c9df7f9))
* **encfold:** dynamic compression in next-start, --no-dynamic-compression to opt out ([0136ac4](https://github.com/codibre/server-sidecars/commit/0136ac4183abd848e8846766e0e79f70987df80d))

### Bug Fixes

* **encfold:** honor zstd level via Node params + prune sidecars worse than gzip ([2b1b4a0](https://github.com/codibre/server-sidecars/commit/2b1b4a0b0a93384b3b16344bc1f494e2e6901d16)), references [#6](https://github.com/codibre/server-sidecars/issues/6)
* **encfold:** treat res.end(callback) as a callback, never body content ([0b9641d](https://github.com/codibre/server-sidecars/commit/0b9641d5140b3ac246a34de35333c47565093ed6))

## [0.2.0](https://github.com/codibre/server-sidecars/compare/encfold%400.1.1...encfold%400.2.0) (2026-12-16)

### Features

* **encfold:** add postbuild CLI for Next after-build step ([28560f9](https://github.com/codibre/server-sidecars/commit/28560f9670396dbbc0ddf03587f349563c45702a))
* **encfold:** encfold next-start — drop-in server command ([aa46cec](https://github.com/codibre/server-sidecars/commit/aa46cec1b7fbd1d3d7acc788eeee0e78dd5b5c17))
* **encfold:** framework-agnostic sidecar serving handler ([ac7dc12](https://github.com/codibre/server-sidecars/commit/ac7dc12c3d33285abde44b831bb5c1084d03822b))

### Bug Fixes

* **encfold:** keep encfold/next free of optional fastify peers ([7f7412c](https://github.com/codibre/server-sidecars/commit/7f7412c30251c1466e21d88aa9b077fc3aaad1a9))

## [0.1.1](https://github.com/codibre/server-sidecars/compare/encfold%400.1.0...encfold%400.1.1) (2026-12-15)

### Bug Fixes

* **encfold:** make fastify-plugin an optional peer instead of a dependency ([0e83129](https://github.com/codibre/server-sidecars/commit/0e8312906286dca35983b146af7efcbe09ab7ca3))

All notable changes to this project will be documented in this file. Releases use [Conventional Commits](https://www.conventionalcommits.org/) and are tagged as `encfold@<version>`.
