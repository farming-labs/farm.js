import { Suspense } from "react";
import { redirect } from "@farm.js/core/navigation";

export const dynamic = "force-dynamic";

async function LateRedirect(): Promise<never> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  redirect("/next/target");
}

// redirect() after the shell has streamed: the status is already 200.
export default function StreamedRedirectPage() {
  return (
    <section>
      <h1>Streamed redirect</h1>
      <Suspense fallback={<p>Loading</p>}>
        <LateRedirect />
      </Suspense>
    </section>
  );
}
