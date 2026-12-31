import { after } from "@farm.js/core/after";
import { afterLog } from "../../lib/after-log";
import { waitForStream } from "../../lib/stream-gate";

const TOKEN = /^[a-zA-Z0-9_-]{1,80}$/;

// after() runs once the response has finished: the page is sent first, the marker written later.
export default async function AfterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Farm's page props: `searchParams` is a promise (the RSC engine passes the object, which
  // `await` returns as it is).
  const { token, hold } = await searchParams;
  const scheduledAt = Date.now();
  if (typeof token === "string" && TOKEN.test(token)) {
    after(async () => {
      // The browser contract can keep the work pending until it has the whole response.
      if (hold === token) await waitForStream(searchParams);
      await new Promise((resolve) => setTimeout(resolve, 600));
      afterLog().set(token, { token, scheduledAt, completedAt: Date.now() });
    });
  }
  return (
    <section>
      <h1>After</h1>
      <p data-testid="after-status">{typeof token === "string" && TOKEN.test(token) ? "scheduled" : "missing token"}</p>
    </section>
  );
}
