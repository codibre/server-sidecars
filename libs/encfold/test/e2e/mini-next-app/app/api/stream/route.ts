/**
 * Never-ending-style stream: dynamic compression must degrade to raw
 * passthrough (text/event-stream is not in the compressible allowlist).
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode('data: hello\n\n'));
      setTimeout(() => {
        controller.enqueue(encoder.encode('data: world\n\n'));
        controller.close();
      }, 25);
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream' },
  });
}
