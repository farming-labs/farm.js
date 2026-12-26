import { Summary } from "../../action-element/summary";
import { reserveSeat } from "../../action-nojs/actions";

export const dynamic = "force-static";

export function generateStaticParams() {
  return [{ kind: "call" }, { kind: "form" }];
}

// Prerendered pages that post a server action: a client component that calls one, and a form.
export default async function StaticActionPage({
  params,
}: {
  params: { kind: string } | Promise<{ kind: string }>;
}) {
  const { kind } = await params;
  return (
    <section>
      <h1>{`Static action: ${kind}`}</h1>
      {kind === "call" ? (
        <Summary />
      ) : (
        <form action={reserveSeat}>
          <input name="seat" aria-label="Seat" defaultValue="12A" />
          <button type="submit">Reserve</button>
        </form>
      )}
    </section>
  );
}
