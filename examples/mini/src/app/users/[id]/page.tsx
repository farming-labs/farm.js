import type { PageProps } from "@farm.js/mini/node";

type Props = PageProps<"/users/[id]">;

export function generateMetadata({ params }: Props) {
  return { title: `User ${params.id}` };
}

export function generateStaticParams() {
  return [{ id: "ada" }];
}

export default function User({ params, exporting }: Props & { exporting?: boolean }) {
  const next = params.id === "ada" ? "grace" : "ada";
  return (
    <main id="content">
      <article>
        <p className="label">users/[id]/page.tsx</p>
        <h1>User {params.id}</h1>
        <p>
          Mini reads <code>params.id</code> from the URL. This page uses it in the heading and the
          browser tab.
        </p>
        <pre>
          <code>{JSON.stringify(params, null, 2)}</code>
        </pre>
        {exporting ? (
          <a className="action" href="/">
            Back to routes
          </a>
        ) : (
          <a className="action" href={`/users/${next}`}>
            Open /users/{next}
          </a>
        )}
      </article>
    </main>
  );
}
