'use client';

/** Large client bundle so `.next/static/chunks/*.js` exceeds encfold threshold. */
const payload =
  'encfold-e2e-' + 'console.log("chunk");'.repeat(120) + 'x'.repeat(2048);

export default function HomePage() {
  return (
    <main>
      <h1>encfold e2e</h1>
      <p>{payload.length}</p>
    </main>
  );
}
