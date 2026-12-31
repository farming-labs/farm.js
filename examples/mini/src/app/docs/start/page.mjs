export const metadata = {
  title: "Create & run a Farm.js app",
  description: "Start a blog locally.",
};

export default function Page() {
  return {
    title: metadata.title,
    steps: ["pnpm create @farm.js/app my-blog", "cd my-blog", "pnpm dev"],
  };
}
