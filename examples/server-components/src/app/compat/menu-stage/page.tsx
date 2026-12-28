import { MenuStage } from "../../../components/compat/menu-kit";

// An async page that imports the menu kit itself, so the kit is one of this page's boundaries
// while a client component on another route (layout-menu.tsx) imports its parts.
export default async function MenuStagePage() {
  const label = await Promise.resolve("Staged menu");
  return (
    <section>
      <h1>Menu stage</h1>
      <MenuStage label={label} />
    </section>
  );
}
