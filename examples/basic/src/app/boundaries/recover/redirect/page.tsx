"use client";
import { redirect } from "@farm.js/core/navigation";
import { useState } from "react";

// Redirects in the browser, after it has loaded.
export default function RedirectOnClickPage() {
  const [leaves, setLeaves] = useState(false);
  if (leaves) redirect("/boundaries/recover/click");
  return (
    <section>
      <h1>Still here</h1>
      <button type="button" onClick={() => setLeaves(true)}>
        Leave
      </button>
    </section>
  );
}
