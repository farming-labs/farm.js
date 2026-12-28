"use client";
import { useState } from "react";
import { apiClient } from "../lib/api";

export function ApiCallersClient() {
  const [echo, setEcho] = useState("");
  return (
    <button
      type="button"
      onClick={async () => {
        const { data } = await apiClient.echo.get({ query: { word: "browser" } });
        setEcho(data?.echo ?? "failed");
      }}
    >
      {`Call: ${echo}`}
    </button>
  );
}
