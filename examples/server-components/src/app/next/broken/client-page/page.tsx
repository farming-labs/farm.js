"use client";
import { FailOnClick } from "../../../../components/next/fail-on-click";

export default function ClientBrokenPage() {
  return (
    <section>
      <h1>Failure of a client page</h1>
      <FailOnClick />
    </section>
  );
}
