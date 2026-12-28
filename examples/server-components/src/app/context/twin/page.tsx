import { Link } from "@farm.js/core/client";
import { Clicker } from "../../../components/battle/crash";
import { ThemeLabel } from "../../../components/theme";

// Another page than /context/[item], with the same elements in the same places.
export default async function ContextTwinPage() {
  return (
    <section>
      <h1>Twin</h1>
      <ThemeLabel />
      <Clicker name="item" />
      <Link href="/context/b" data-next>
        Next item
      </Link>
      <Link href="/context/a" data-twin>
        Another page
      </Link>
    </section>
  );
}
