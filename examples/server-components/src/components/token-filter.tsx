"use client";
import { asString, useQueryState } from "@farm.js/core/query/client";

/** Writes the query so that the server renders the page for it. */
export function ServerTokenFilter() {
  const [token, setToken] = useQueryState("token", asString, { shallow: false });
  return (
    <button type="button" onClick={() => setToken("rye")}>
      {`Server filter: ${token ?? "none"}`}
    </button>
  );
}

export function TokenFilter() {
  const [token, setToken] = useQueryState("token", asString);
  return (
    <button type="button" onClick={() => setToken("wheat")}>
      {`Filter: ${token ?? "none"}`}
    </button>
  );
}
