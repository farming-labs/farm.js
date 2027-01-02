import { createApp as rust, type FarmApp } from "@farm.js/mini/rust";
import { createApp as blood } from "@farm.js/mini/blood";

export async function checkTypes() {
  for (const create of [rust, blood]) {
    const app = create({ shell: "<main>{{farm:bodyHtml}}</main>" }) satisfies FarmApp;
    const page = { metadata: { title: "Guide" }, default: () => "Hello" };
    const bytes: Uint8Array = await app.renderDocument(page);
    const response: Response = await app.renderPage(page);
    // @ts-expect-error A structured value needs a renderer.
    await app.renderDocument({ ...page, default: () => ({ bytes, response }) });
  }
}
