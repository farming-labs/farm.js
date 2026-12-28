import { Quote } from "../../components/quote";
import { waitForStream, type StreamSearchParams } from "../../lib/stream-gate";

async function getQuote(searchParams: StreamSearchParams) {
  await waitForStream(searchParams);
  return { text: "Promises cross the wire", at: new Date("2026-10-31T00:00:00.000Z") };
}

export default function PromisePage({ searchParams }: { searchParams: StreamSearchParams }) {
  return (
    <section>
      <h1>Promise</h1>
      <Quote quote={getQuote(searchParams)} />
    </section>
  );
}
