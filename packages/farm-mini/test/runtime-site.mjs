// Imported by every runtime under test, so it uses nothing but the language.
export const html = "<h1>Share a file</h1>" + "<p>Choose who can read it. 共有</p>".repeat(200);
export const markdown =
  "# Share a file\n\nChoose who can read it. 共有\n\n## Stop sharing\n\nRemove them.\n";
export const options = {
  metadata: { url: "https://public.example" },
  renderer: { renderToString: (body) => body },
  pages: {
    "/share": { metadata: { title: "Share a file" }, markdown, default: () => html },
    "/files/[id]": { metadata: { title: "File" }, default: ({ params }) => "File " + params.id },
  },
  redirects: { "/old": "/share" },
};
