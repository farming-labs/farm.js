import { Link } from "@farm.js/core/client";

// Beside `[owner]`, not in it: `repos/[owner]/layout.tsx` does not wrap this page, though
// `/repos/trending` also fits its URL.
export default function TrendingPage() {
  return (
    <div style={{ padding: "2rem" }}>
      <h1 data-testid="trending-title">Trending repositories</h1>
      <Link href="/repos/kinfish/farm.js" data-testid="trending-link">
        kinfish/farm.js
      </Link>
    </div>
  );
}
