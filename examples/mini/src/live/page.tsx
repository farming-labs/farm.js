export const metadata = { title: "Run locally", description: "Start the development server." };

type Props = { requestId: string; links?: boolean };

export default function Page({ requestId, links }: Props) {
  return (
    <>
      <main data-request={requestId}>
        <article>
          <h1>{metadata.title}</h1>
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
