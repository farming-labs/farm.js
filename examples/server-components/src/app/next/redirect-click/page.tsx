"use client";
import { redirect } from "@farm.js/core/navigation";
import { useState } from "react";

export default function RedirectClickPage() {
  const [leaves, setLeaves] = useState(false);
  if (leaves) redirect("/next/target");
  return (
    <section>
      <h1>Redirect in the browser</h1>
      <button type="button" onClick={() => setLeaves(true)}>
        Leave
      </button>
    </section>
  );
}
