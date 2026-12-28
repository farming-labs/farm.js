import { RemoveButton } from "../not-found-click/remove-button";
import { CrashButton } from "./crash-button";

// A file in production: no server renders its URL.
export const dynamic = "force-static";

export default function PrerenderedPage() {
  return (
    <section>
      <h1>Prerendered</h1>
      <RemoveButton /> <CrashButton />
    </section>
  );
}
