import { createServer } from "node:http";

export const metadata = { title: "Framework benchmark fixture" };
export const shell = `<!doctype html>
<html lang="{{farm:lang}}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{farm:title}}</title>
    <link rel="stylesheet" href="/benchmark.css">
    {{farm:headHtml}}
  </head>
  <body>{{farm:bodyHtml}}</body>
</html>`;

export function serve(render) {
  const server = createServer(async (req, res) => {
    if (req.url !== "/") return void res.writeHead(404).end();
    const html = await render();
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Length": html.length,
      })
      .end(html);
  });
  server.listen(Number(process.env.PORT), "127.0.0.1");
}
