export const metadata = {
  title: "Create & run a Farm.js app",
  description: "Start a blog locally.",
  lastModified: "2026-12-31",
};

const steps = ["pnpm create @farm.js/app my-blog", "cd my-blog", "pnpm dev"];
export const markdown = [
  "# " + metadata.title,
  "",
  metadata.description,
  "",
  "```sh",
  ...steps,
  "```",
  "",
].join("\n");

export default function Page() {
  return { title: metadata.title, steps };
}
