import type { PageProps } from "@farm.js/core";
import { ThemeIsland } from "../../../components/theme-island";

// Each page's HTML shows the theme the visitor had when the server rendered it.
export default function ThemePage({ params }: PageProps<"/theme/[page]">) {
  return (
    <main>
      <h1 data-testid="theme-title">{`Theme ${params.page}`}</h1>
      <ThemeIsland />
      <a href="/theme/one">one</a> <a href="/theme/two">two</a>
    </main>
  );
}
