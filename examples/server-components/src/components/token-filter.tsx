"use client";
import { asString, useQueryState } from "@farm.js/core/query/client";

export function TokenFilter() {
  const [token, setToken] = useQueryState("token", asString);
  return (
    <button type="button" onClick={() => setToken("wheat")}>
      {`Filter: ${token ?? "none"}`}
    </button>
  );
}
