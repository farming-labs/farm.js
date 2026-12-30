"use client";

import { RefreshPanel } from "../../../components/refresh-panel";

export const dynamic = "force-dynamic";

// The same page below a layout that changes on each refresh.
export default function CountedClientRefreshPage() {
  return <RefreshPanel />;
}
