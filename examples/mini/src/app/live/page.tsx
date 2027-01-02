export const dynamic = "force-dynamic";
export const metadata = {
  title: { absolute: "Run locally" },
  description: "Start the development server.",
};

type Props = { requestId?: string; links?: boolean };

export default function Page({ requestId = crypto.randomUUID(), links }: Props) {
  return (
    <>
      <main data-request={requestId}>
        <article>
          <h1>{metadata.title.absolute}</h1>
          <ol>
            <li>
              <code>pnpm install</code>
            </li>
            <li>
              <code>pnpm dev</code>
            </li>
          </ol>
        </article>
      </main>
      {links && (
        <>
          <a rel="next" href="/docs/start">
            Start a blog
          </a>
          <script type="module" src="/reader.js" />
        </>
      )}
    </>
  );
}
