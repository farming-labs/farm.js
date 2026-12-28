"use client";
import { useState } from "react";
import { useSearchParams } from "@farm.js/core/navigation";
import { asString, useQueryState } from "@farm.js/core/query/client";

/** Hydrates once it is on screen, which can be after another component changed the URL. */
export const island = "visible";

export function LateAddress() {
  const [token] = useQueryState("token", asString);
  const search = useSearchParams().toString();
  const [clicks, setClicks] = useState(0);
  return (
    <button type="button" data-testid="late" onClick={() => setClicks(clicks + 1)}>
      {[token ?? "none", search || "empty", clicks].join(" ")}
    </button>
  );
}
