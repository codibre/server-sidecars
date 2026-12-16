import { NextResponse } from 'next/server';

/**
 * Large JSON payload so the dynamic-compression threshold is exceeded.
 * force-dynamic: keep this route per-request (no build-time prerender of the
 * streaming/caching behavior the e2e pins).
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({ data: 'encfold-e2e-'.repeat(400) });
}
