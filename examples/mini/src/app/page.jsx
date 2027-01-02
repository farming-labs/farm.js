import { Landscape } from "../landscape.tsx";

export const metadata = { title: { absolute: "Farm.js Mini" } };

const routes = [
  { name: "Getting started", file: "docs/start/page.tsx", href: "/docs/start" },
  { name: "Dynamic route", file: "users/[id]/page.tsx", href: "/users/ada" },
  { name: "Live render", file: "live/page.tsx", href: "/live", serverOnly: true },
  { name: "Not found", file: "not-found.tsx", href: "/missing" },
];

export default function Home({ exporting = false }) {
  const visible = routes.filter((route) => !exporting || !route.serverOnly);
  return (
    <main id="content">
      <header className="hero">
        <div>
          <p className="label">
            <i /> Server-rendered React
          </p>
          <h1>Farm.js Mini</h1>
          <p>
            One file per page. Open a route below to see how a file in <code>src/app</code> becomes
            a URL.
          </p>
        </div>
        <Landscape />
      </header>

      <nav aria-label="Example routes">
        <div className="row label" aria-hidden="true">
          <span>Example</span>
          <span>File in src/app</span>
          <span>URL</span>
        </div>
        {visible.map(({ name, file, href }, index) => (
          <a className="row" href={href} key={file}>
            <span>
              <small>0{index + 1}</small>
              {name}
            </span>
            <code>{file}</code>
            <code>{href}</code>
          </a>
        ))}
      </nav>
    </main>
  );
}
