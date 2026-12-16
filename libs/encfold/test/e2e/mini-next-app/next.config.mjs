import { withEncfold } from 'encfold/next';

// Dogfoods the wiring documented in the package README: `withEncfold` from
// `encfold/next` applies the recommended `compress: false` (this e2e serves
// `/_next/static` sidecars via the encfold Fastify plugin and compresses
// nothing else). Also pins that `encfold/next` stays importable without any
// Fastify peer installed.
const nextConfig = withEncfold({
  basePath: '/demo-app',
});

export default nextConfig;
