import { Link } from "@farm.js/core";
import { CoreRootClient } from "../../components/core-root";

// The root entry in server and browser code, as `@farm.js/core/client` and `/navigation` are.
export default function CoreRootPage() {
  return (
    <section>
      <h1>Core root</h1>
      <Link href="/nav/a">Server link</Link>
      <CoreRootClient />
    </section>
  );
}
