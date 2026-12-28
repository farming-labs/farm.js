import { getTheme } from "@farm.js/core/theme/server";
import { ColorModeButton } from "../../components/color-mode";

export const dynamic = "force-dynamic";

// The `theme` config: the saved preference, read by the server and by the browser.
export default function ColorModePage() {
  return (
    <section>
      <h1>Color mode</h1>
      <p data-testid="server-theme">{getTheme()}</p>
      <ColorModeButton />
    </section>
  );
}
