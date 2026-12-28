import type { LayoutProps } from "@farm.js/core";
import { Link } from "@farm.js/core/client";

// A server layout that shows a param of its own route segment. Moving to another repository of
// the same owner keeps it; moving to another owner renders it again.
export default function OwnerLayout({ children, params }: LayoutProps<"/repos/[owner]/[repo]">) {
  return (
    <section data-testid="owner-layout">
      <p data-testid="owner-layout-owner">Repositories of {params.owner}</p>
      <nav className="flex gap-4 text-sm">
        {["kinfish/farm.js", "kinfish/docs", "octocat/hello"].map((repo) => (
          <Link key={repo} href={`/repos/${repo}`} data-testid={`owner-link-${repo}`}>
            {repo}
          </Link>
        ))}
      </nav>
      {children}
    </section>
  );
}
