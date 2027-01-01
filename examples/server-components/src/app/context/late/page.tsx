import { Suspense } from "react";
import { ThemeBadge, ThemeLabel } from "../../../components/theme";
import { waitForStream, type StreamSearchParams } from "../../../lib/stream-gate";

async function Slow({ searchParams }: { searchParams: StreamSearchParams }) {
  await waitForStream(searchParams);
  return <ThemeBadge />;
}

// The layout's provider can change before the slow content is there (contract.spec.ts).
export default function LateContextPage({ searchParams }: { searchParams: StreamSearchParams }) {
  return (
    <section>
      <h1>Late context</h1>
      <ThemeLabel />
      <Suspense fallback={<p>Loading the badge</p>}>
        <Slow searchParams={searchParams} />
      </Suspense>
    </section>
  );
}
