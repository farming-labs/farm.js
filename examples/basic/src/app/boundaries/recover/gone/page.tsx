"use client";
import { notFound } from "@farm.js/core/navigation";
import { useState } from "react";

// Finds out in the browser, after it has loaded, that what it shows is gone.
export default function GoneOnClickPage() {
  const [gone, setGone] = useState(false);
  if (gone) notFound();
  return (
    <section>
      <h1>Still there</h1>
      <button type="button" onClick={() => setGone(true)}>
        Remove
      </button>
    </section>
  );
}
