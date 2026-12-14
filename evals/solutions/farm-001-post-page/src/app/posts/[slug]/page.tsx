import type { PageProps } from "@farm.js/core";
import { notFound } from "@farm.js/core/navigation";
import { getPost } from "../../../lib/posts";

export default function PostPage({ params }: PageProps<"/posts/[slug]">) {
  const post = getPost(params.slug);
  if (!post) notFound();

  return (
    <article>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
    </article>
  );
}
