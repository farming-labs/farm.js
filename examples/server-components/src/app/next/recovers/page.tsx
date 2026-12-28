import { cookies } from "@farm.js/core/headers";

export const dynamic = "force-dynamic";

// A page that fails until something outside it is fixed: here, until a cookie is there.
export default function RecoversPage() {
  if (!cookies().get("contract-recovered")) throw new Error("recovers page: secret detail");
  return <h1>Recovered</h1>;
}
