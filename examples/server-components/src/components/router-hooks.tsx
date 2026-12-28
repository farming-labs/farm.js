"use client";
import { useState } from "react";
import { useBlocker, useNavigation, useScrollRestoration } from "@farm.js/core/client";
import { useRouter } from "@farm.js/core/navigation";

export function NavigationState() {
  const { pending, to, action } = useNavigation();
  return (
    <output data-testid="navigation">{pending ? `${action} ${to?.pathname}` : "idle"}</output>
  );
}

export function ScrollPanel() {
  const ref = useScrollRestoration<HTMLDivElement>("panel");
  return (
    <div ref={ref} data-testid="panel" style={{ height: 80, overflow: "auto" }}>
      <div style={{ height: 2000 }}>Scrolls by itself</div>
    </div>
  );
}

export function Draft() {
  const [draft, setDraft] = useState("");
  const router = useRouter();
  useBlocker({ when: draft !== "", message: "Discard the draft?" });
  return (
    <form>
      <input aria-label="Draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <output data-testid="draft">{draft}</output>
      <button type="button" onClick={() => router.push("/address/two")}>
        Push
      </button>
      <button type="button" onClick={() => void router.refresh()}>
        Refresh
      </button>
    </form>
  );
}
