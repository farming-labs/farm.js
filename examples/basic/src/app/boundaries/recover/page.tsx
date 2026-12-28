import { cookies } from "@farm.js/core/headers";

export const dynamic = "force-dynamic";

// Fails until something outside the page is fixed: here, until a cookie is there.
export default function RecoverPage() {
  if (!cookies().get("boundary-recovered")) throw new Error("Not recovered yet");
  return <h1>Recovered</h1>;
}
