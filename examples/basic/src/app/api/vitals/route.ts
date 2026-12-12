/**
 * Receives the web vitals reports the fixture app's `webVitals()` plugin
 * sends with `navigator.sendBeacon`. The beacon posts the JSON body as
 * `text/plain`, so the handler reads it with `request.text()`.
 *
 * GET is a test-only read-back for `tests/e2e/web-vitals.spec.ts`: it returns
 * every report received so far in this server process.
 */

interface WebVitalsReport {
  route: string;
  pageViewId: string;
  lcp?: number;
  cls?: number;
  inp?: number;
  ttfb?: number;
  collectedAt: number;
}

const reports: WebVitalsReport[] = [];

export async function POST(request: Request) {
  let report: WebVitalsReport;
  try {
    report = JSON.parse(await request.text()) as WebVitalsReport;
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  reports.push(report);
  return new Response(null, { status: 204 });
}

export async function GET() {
  return Response.json(reports);
}
