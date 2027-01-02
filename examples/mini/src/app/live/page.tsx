export const dynamic = "force-dynamic";
export const metadata = {
  title: "Live render",
  description: "See a new request ID on each render.",
};

export default function Live() {
  const id = crypto.randomUUID();

  return (
    <main id="content" data-request={id}>
      <article>
        <p className="label">live/page.tsx</p>
        <h1>{metadata.title}</h1>
        <p>
          With <code>dynamic = "force-dynamic"</code>, Mini runs this component on every request.
          Render it again to get a new ID.
        </p>
        <pre>
          <code>{id}</code>
        </pre>
        <a className="action" href="/live">
          Render again
        </a>
      </article>
    </main>
  );
}
