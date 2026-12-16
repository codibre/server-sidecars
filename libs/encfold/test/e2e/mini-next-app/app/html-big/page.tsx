/**
 * Large server-rendered HTML page with a deterministic payload above the
 * dynamic-compression threshold. `force-dynamic` guarantees per-request SSR
 * streaming (pipe-readable.js → res.flushHeaders()), covering the buffered
 * wrapper's flushHeaders no-op path against the real Next.js pipeline.
 */
export const dynamic = 'force-dynamic';

export default function HtmlBigPage() {
  return (
    <main>
      <h1>encfold html e2e</h1>
      <pre>{'<div>encfold</div>\n'.repeat(300)}</pre>
    </main>
  );
}
