import { Suspense } from "react";
import { Counter } from "../../components/counter";
import { waitForStream, type StreamSearchParams } from "../../lib/stream-gate";

async function Slow({ searchParams }: { searchParams: StreamSearchParams }) {
  await waitForStream(searchParams);
  return (
    <div>
      <p data-testid="slow-content">Slow content arrived</p>
      {/* Only a browser without JavaScript loads this; a streamed navigation leaves it inert. */}
      <noscript>
        <img src="/noscript-pixel/stream" alt="" />
      </noscript>
      <Counter start={0} label="Late" />
    </div>
  );
}

export default function StreamPage({ searchParams }: { searchParams: StreamSearchParams }) {
  return (
    <section>
      <h1>Stream</h1>
      <Counter start={0} label="Early" />
      <Suspense fallback={<p data-testid="slow-fallback">Loading slow content</p>}>
        <Slow searchParams={searchParams} />
      </Suspense>
    </section>
  );
}
