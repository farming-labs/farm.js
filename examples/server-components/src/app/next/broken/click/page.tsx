import { FailOnClick } from "../../../../components/next/fail-on-click";

export const dynamic = "force-dynamic";

export default function ClickBrokenPage() {
  return (
    <section>
      <h1>Failure in the browser</h1>
      <FailOnClick />
    </section>
  );
}
