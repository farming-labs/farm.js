export const metadata = {
  title: "Create & run a Farm.js app",
  description: "Start a blog locally.",
  lastModified: "2026-12-31",
};

const steps = ["pnpm create @farm.js/app my-blog", "cd my-blog", "pnpm dev"];

export const markdown = [
  `# ${metadata.title}`,
  "",
  metadata.description,
  "",
  "```sh",
  ...steps,
  "```",
  "",
].join("\n");

export default function Page() {
  return (
    <main id="content">
      <article>
        <p className="label">docs/start/page.tsx</p>
        <h1>{metadata.title}</h1>
        <p>Create a blog and start the development server.</p>
        <ol>
          {steps.map((step) => (
            <li key={step}>
              <code>{step}</code>
            </li>
          ))}
        </ol>
        <p>The same steps are available as Markdown for tools and agents.</p>
      </article>
    </main>
  );
}
