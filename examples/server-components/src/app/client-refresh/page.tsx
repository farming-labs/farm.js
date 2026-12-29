"use client";

import { RefreshPanel } from "../../components/refresh-panel";

export const dynamic = "force-dynamic";

// A client page below layouts whose output stays the same on a refresh.
export default function ClientRefreshPage() {
  return <RefreshPanel />;
}
