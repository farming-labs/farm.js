"use client";
import { useRouter } from "@farm.js/core/client";
import { asString, useQueryState } from "@farm.js/core/query/client";

export const island = "load";

/** Changes the page's URL without a navigation. */
export function AddressWriter() {
  const [token, setToken] = useQueryState("token", asString);
  const router = useRouter();
  return (
    <p>
      <button type="button" onClick={() => setToken("wheat")}>
        {`Write query: ${token ?? "none"}`}
      </button>
      <button
        type="button"
        onClick={() => router.pushState({ open: true }, "/late-address?tab=2")}
      >
        {`Push state: ${router.pageState ? "open" : "closed"}`}
      </button>
    </p>
  );
}
