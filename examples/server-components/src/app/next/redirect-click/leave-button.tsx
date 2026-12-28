"use client";
import { redirect } from "@farm.js/core/navigation";
import { useState } from "react";

export function LeaveButton() {
  const [leaves, setLeaves] = useState(false);
  if (leaves) redirect("/next/target");
  return (
    <button type="button" onClick={() => setLeaves(true)}>
      Leave
    </button>
  );
}
