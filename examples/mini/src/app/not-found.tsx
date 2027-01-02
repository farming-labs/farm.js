export const metadata = {
  title: "Page not found",
  description: "The page may have moved.",
};

export default function NotFound() {
  return (
    <main id="content">
      <article>
        <p className="label">404 / not-found.tsx</p>
        <h1>{metadata.title}</h1>
        <p>
          No file matches this URL. Mini uses the shared <code>not-found.tsx</code> page and returns
          HTTP 404.
        </p>
        <a className="action" href="/">
          Back to routes
        </a>
      </article>
    </main>
  );
}
