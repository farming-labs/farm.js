import { posts } from "../lib/posts";

export default function HomePage() {
  return (
    <main>
      <h1>Field Notes</h1>
      <ul>
        {posts.map((post) => (
          <li key={post.slug}>
            <a href={`/posts/${post.slug}`}>{post.title}</a>
          </li>
        ))}
      </ul>
    </main>
  );
}
