"use client";
import { notFound } from "@farm.js/core/navigation";
import { useState } from "react";

export function RemoveButton() {
  const [removed, setRemoved] = useState(false);
  if (removed) notFound();
  return (
    <button type="button" onClick={() => setRemoved(true)}>
      Remove
    </button>
  );
}
