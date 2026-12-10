export interface Post {
  slug: string;
  title: string;
  body: string;
}

export const posts: Post[] = [
  {
    slug: "first-frost",
    title: "First frost on the east field",
    body: "The squash came in two days before the frost, which is the closest we have cut it in years.",
  },
  {
    slug: "seed-library",
    title: "Opening the seed library",
    body: "Neighbours can now borrow seed in spring and return a share of their harvest in autumn.",
  },
];

export function getPost(slug: string): Post | undefined {
  return posts.find((post) => post.slug === slug);
}
