import type { FarmDevtoolsSnapshot, FarmTrafficCategory } from "@farm.js/core";
import { codeBlock, escapeHtml as esc, heading, property } from "./ui.js";
import { icon } from "./icons.js";

type Traffic = NonNullable<FarmDevtoolsSnapshot["traffic"]>;
type Entry = Traffic["recent"][number];

const purposes = {
  "training-crawler": ["Training crawler", "Crawls pages to collect material for model training."],
  "search-crawler": ["AI search crawler", "Indexes pages for links and citations in AI answers."],
  crawler: ["Other AI crawler", "An AI crawler with no specific training or search label."],
  agent: ["Agent", "An AI assistant or agent fetching a page, often at a user’s request."],
  harness: ["Coding agent", "A coding assistant or MCP client calling your app."],
  search: ["Search engine", "Indexes pages for a search engine."],
  preview: ["Link preview", "Fetches a page to show a preview of a shared link."],
  monitor: ["Monitor or cron", "A health check or scheduled request."],
  bot: ["Other bot", "An automated client with no more specific label."],
  script: ["Script", "A command-line tool or HTTP library."],
  browser: ["Browser", "The request carries browser fetch metadata."],
  unknown: [
    "Unclassified",
    "Farm.js could not identify the client. This can include people and automated requests.",
  ],
} as const satisfies Record<FarmTrafficCategory, readonly [string, string]>;

const titles = { category: "Purpose", client: "Named clients", route: "Routes" };
const dimensions = ["category", "client", "route"] as const;
type Dimension = (typeof dimensions)[number];
const clientName = (entry: Entry) => entry.client ?? entry.traffic.agent;
const keyOf = {
  category: (entry: Entry) => entry.traffic.category,
  client: clientName,
  route: (entry: Entry) => entry.route ?? entry.pathname,
};
const labelFor = (key: Dimension, value: string) =>
  key === "category" ? purposes[value as FarmTrafficCategory][0] : value;

export function trafficFilters() {
  return {
    query: "",
    errors: false,
    crawlers: false,
    path: "",
    slow: false,
    dimension: "category" as Dimension,
    selected: {} as Partial<Record<Dimension, string>>,
  };
}
type Filters = ReturnType<typeof trafficFilters>;

function ranks(entries: Entry[], key: Dimension, filters: Filters) {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const value = keyOf[key](entry);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const items = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const buttons = items.map(([name, count]) => {
    const label = labelFor(key, name);
    const title = key === "category" ? purposes[name as FarmTrafficCategory][1] : name;
    return `<button type="button" data-traffic-${key}="${esc(name)}" title="${esc(title)}"
      aria-pressed="${filters.selected[key] === name}" aria-label="${esc(label)}"
      class="fd-traffic-rank"><span style="width:${(count / entries.length) * 100}%" aria-hidden="true"></span>
      <span>${esc(label)}</span><span>${count}</span></button>`;
  });
  return `<section data-group="${key}" data-current="${filters.dimension === key}" aria-label="${titles[key]}">
    <div class="fd-traffic-group"><h3 class="fd-label">${titles[key]}</h3>
    ${key === "category" ? `<button type="button" data-traffic-category="all" aria-pressed="${!filters.selected.category}">All</button>` : ""}</div>
    <div class="fd-traffic-ranks">${buttons.join("") || `<p class="fd-subtitle">${entries.length ? "No named clients" : "No matches"}</p>`}</div>
    </section>`;
}

function crawlerPages(entries: Entry[], filters: Filters) {
  if (!entries.length) return "";
  const paths = new Map<string, number>();
  const clients = new Set<string>();
  const pairs = new Map<
    string,
    {
      path: string;
      client?: string;
      purpose: string;
      requests: number;
      errors: number;
      lastSeen: string;
    }
  >();
  for (const entry of entries) {
    const path = entry.pathname;
    const client = clientName(entry);
    paths.set(path, (paths.get(path) ?? 0) + 1);
    if (client) clients.add(client);
    const key = JSON.stringify([path, client]);
    const pair = pairs.get(key) ?? {
      path,
      client,
      purpose: purposes[entry.traffic.category][0],
      requests: 0,
      errors: 0,
      lastSeen: entry.timestamp,
    };
    pair.requests++;
    if (entry.status >= 400) pair.errors++;
    if (entry.timestamp > pair.lastSeen) pair.lastSeen = entry.timestamp;
    pairs.set(key, pair);
  }
  const ranked = [...pairs.values()].sort(
    (a, b) =>
      paths.get(b.path)! - paths.get(a.path)! ||
      a.path.localeCompare(b.path) ||
      b.requests - a.requests ||
      (a.client ?? "").localeCompare(b.client ?? ""),
  );
  return `<p class="fd-subtitle">${paths.size} ${paths.size === 1 ? "path" : "paths"} · ${clients.size} named ${clients.size === 1 ? "crawler" : "crawlers"}</p>
    <div class="fd-crawl-scroll"><table aria-label="AI crawler pages">
    <thead><tr><th>Requested path</th><th>Crawler</th><th>Requests</th><th>Errors</th><th>Last seen</th></tr></thead>
    <tbody>${ranked
      .map(({ path, client, purpose, requests, errors, lastSeen }) => {
        const name = esc(client);
        const page = esc(path);
        return `<tr class="fd-crawl-row">
        <td><button type="button" data-crawl-path="${page}" aria-pressed="${filters.path === path}" aria-label="Filter by path ${page}"><code>${page}</code></button></td>
        <td>${client ? `<button type="button" data-crawl-client="${name}" aria-pressed="${filters.selected.client === client}" aria-label="Filter by crawler ${name} (${esc(purpose)})"><span>${name}<small>${esc(purpose)}</small></span></button>` : "Unnamed crawler"}</td>
        <td>${client ? `<button type="button" data-crawl-path="${page}" data-crawl-client="${name}" aria-label="View ${name} requests to ${page} (${requests})">${requests} ${icon("chevron")}</button>` : requests}</td>
        <td data-failed="${errors > 0}">${errors}</td>
        <td><time dateTime="${esc(lastSeen)}" title="${esc(lastSeen)}">${esc(new Date(lastSeen).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }))}</time></td>
      </tr>`;
      })
      .join("")}</tbody></table></div>
    <p class="fd-subtitle">Select a path or crawler to filter. Select a request count to inspect both. Crawler names are self-reported.</p>`;
}

function requestRow(entry: Entry, index: number, crawlers: boolean) {
  const { pathname, route, status, method, traceId, timestamp, durationMs } = entry;
  const [label, description] = purposes[entry.traffic.category];
  const client = clientName(entry);
  return `<details class="fd-traffic-row">
    <summary>
      ${icon("chevron")}<span class="fd-mono">${esc(method)}</span>
      <code title="${esc(pathname)}">${esc(crawlers ? pathname : (route ?? pathname))}</code>
      <span class="fd-traffic-sender">${esc(client ?? label)}${client ? `<small>${esc(label)}</small>` : ""}</span>
      <span class="fd-mono" data-failed="${status >= 400}">${esc(status)}</span>
      <span class="fd-mono">${esc(durationMs)} ms</span>
    </summary>
    <div class="fd-traffic-detail">
      <p>${esc(description)}${entry.traffic.category !== "unknown" ? " Client names are self-reported." : ""}</p>
      <dl>${property("Path", pathname)}${route ? property("Route", route) : ""}
        ${property("Started", timestamp)}${traceId ? property("Trace ID", traceId) : ""}</dl>
      ${traceId ? `<button type="button" class="fd-link-button" data-copy="traffic-${index}">${icon("copy")}Copy trace ID</button>` : ""}
    </div></details>`;
}

const production = `<p class="fd-subtitle fd-traffic-guide">For production, open your project in
  <a href="https://app.farmjs.dev/dashboard" target="_blank" rel="noopener noreferrer">Farm.js Infra ${icon("external")}</a>
  and select Agent traffic. Local history stays here.</p>`;

export function renderTraffic(
  main: HTMLElement,
  traffic: Traffic | undefined,
  filters: Filters,
  copyValues: Map<string, string>,
) {
  if (!traffic?.enabled) {
    const snippet = `observability: {\n  tracing: {\n    classifyTraffic: true,\n  },\n}`;
    copyValues.set("traffic-config", snippet);
    main.innerHTML =
      heading("Traffic", "Inspect requests to this development server.", "Disabled") +
      `<section class="fd-section"><p>Set <code>observability.tracing.classifyTraffic</code> to <code>true</code> in <code>farm.config.ts</code>. If you select specific span types, include request spans.</p>
      ${codeBlock(snippet, "farm.config.ts", "traffic-config")}
      <p class="fd-subtitle">Restart the dev server, visit a route and refresh DevTools.</p>${production}</section>`;
    return;
  }
  const { recent, counts } = traffic;
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  main.innerHTML = `<div class="fd-page-heading fd-traffic-heading"><div><h2>Traffic</h2>
    <p class="fd-subtitle">Last 100 requests to this development server.</p></div>
    <button type="button" class="fd-traffic-total" aria-expanded="false" aria-controls="fd-traffic-counts">
      <span class="fd-label">This session ${icon("chevron")}</span>
      <span class="fd-stat-value">${total.toLocaleString()}</span></button></div>
    <dl class="fd-traffic-counts" id="fd-traffic-counts" hidden>${Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(
        ([category, count]) =>
          `<div><dt>${esc(labelFor("category", category))}</dt><dd class="fd-mono">${count.toLocaleString()}</dd></div>`,
      )
      .join("")}</dl>`;
  const session = main.querySelector<HTMLButtonElement>(".fd-traffic-total")!;
  const totals = main.querySelector<HTMLElement>(".fd-traffic-counts")!;
  session.disabled = !total;
  session.onclick = () => {
    totals.hidden = !totals.hidden;
    session.setAttribute("aria-expanded", String(!totals.hidden));
  };
  if (!recent.length) {
    main.insertAdjacentHTML(
      "beforeend",
      `<section class="fd-section"><p>No traced requests recorded yet. Visit a route and refresh DevTools.</p>${production}</section>`,
    );
    return;
  }
  const requests = recent.map((entry, index) => {
    if (entry.traceId) copyValues.set(`traffic-${index}`, entry.traceId);
    return { ...entry, index };
  });
  main.insertAdjacentHTML(
    "beforeend",
    `<div class="fd-traffic">
    <div class="fd-traffic-views" role="group" aria-label="Traffic view">
      <button type="button" data-traffic-view="all">All traffic</button>
      <button type="button" data-traffic-view="crawlers">Crawler pages</button>
    </div>
    <div class="fd-traffic-controls">
      <label class="fd-search">${icon("search")}<input type="search" aria-label="Filter traffic requests"
        placeholder="Path, client, method, status…" value="${esc(filters.query)}" data-filter><kbd>/</kbd></label>
      <button type="button" class="fd-filter-chip" data-traffic-errors title="4xx and 5xx responses">Errors</button>
      <button type="button" class="fd-filter-chip" data-traffic-slow title="Slower than 500 milliseconds">&gt; 500 ms</button>
    </div>
    <div class="fd-traffic-switch" role="group" aria-label="Group requests by">
      ${dimensions.map((key) => `<button type="button" data-dimension="${key}">${titles[key]}</button>`).join("")}
      <button type="button" data-remove="category" data-all>All</button>
    </div>
    <div class="fd-traffic-columns"></div>
    <div class="fd-crawl-report" hidden></div>
    <section class="fd-traffic-results">
      <div class="fd-traffic-summary"><span role="status" class="fd-label"></span>
      <div data-selections></div><button type="button" data-traffic-clear>Clear filters</button></div>
      <div data-traffic-list></div>${production}
    </section></div>`,
  );
  const panel = main.querySelector<HTMLElement>(".fd-traffic")!;
  const search = panel.querySelector<HTMLInputElement>("[data-filter]")!;
  const errors = panel.querySelector<HTMLButtonElement>("[data-traffic-errors]")!;
  const slow = panel.querySelector<HTMLButtonElement>("[data-traffic-slow]")!;
  const clear = panel.querySelector<HTMLButtonElement>("[data-traffic-clear]")!;
  const columns = panel.querySelector<HTMLElement>(".fd-traffic-columns")!;
  const report = panel.querySelector<HTMLElement>(".fd-crawl-report")!;
  const groups = panel.querySelector<HTMLElement>(".fd-traffic-switch")!;
  const selected = panel.querySelector<HTMLElement>("[data-selections]")!;
  const list = panel.querySelector<HTMLElement>("[data-traffic-list]")!;

  function update() {
    const query = filters.query.trim().toLowerCase();
    const matches = requests.filter((entry) => {
      if (filters.errors && entry.status < 400) return false;
      if (filters.slow && entry.durationMs <= 500) return false;
      const category = entry.traffic.category;
      if (
        filters.crawlers &&
        category !== "training-crawler" &&
        category !== "search-crawler" &&
        category !== "crawler"
      )
        return false;
      if (filters.path && filters.path !== entry.pathname) return false;
      return (
        !query ||
        [
          entry.method,
          entry.pathname,
          entry.route,
          entry.status,
          category,
          purposes[category][0],
          clientName(entry),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query)
      );
    });
    // Leave alternatives available in the group being changed, even after a selection.
    const accepts = (entry: Entry, except?: Dimension) =>
      dimensions.every(
        (key) =>
          key === except || !filters.selected[key] || keyOf[key](entry) === filters.selected[key],
      );
    const rows = matches.filter((entry) => accepts(entry));
    errors.setAttribute("aria-pressed", String(filters.errors));
    slow.setAttribute("aria-pressed", String(filters.slow));
    panel
      .querySelectorAll<HTMLButtonElement>("[data-dimension]")
      .forEach((button) =>
        button.setAttribute("aria-pressed", String(button.dataset.dimension === filters.dimension)),
      );
    panel.querySelector<HTMLButtonElement>("[data-all]")!.hidden =
      filters.dimension !== "category" || !filters.selected.category;
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-traffic-view]")) {
      button.setAttribute(
        "aria-pressed",
        String((button.dataset.trafficView === "crawlers") === filters.crawlers),
      );
    }
    columns.hidden = groups.hidden = filters.crawlers;
    report.hidden = !filters.crawlers || !rows.length;
    report.innerHTML = filters.crawlers ? crawlerPages(rows, filters) : "";
    columns.innerHTML = filters.crawlers
      ? ""
      : dimensions
          .map((key) =>
            ranks(
              matches.filter((entry) => accepts(entry, key)),
              key,
              filters,
            ),
          )
          .join("");
    selected.innerHTML = [...dimensions, "path" as const]
      .map((key) => {
        const value = key === "path" ? filters.path : filters.selected[key];
        if (!value) return "";
        const label = esc(key === "path" ? value : labelFor(key, value));
        return `<button type="button" data-remove="${key}" aria-label="Remove ${label} filter">${label} ${icon("close")}</button>`;
      })
      .join("");
    clear.hidden = !(query || filters.errors || filters.slow || selected.childElementCount);
    panel.querySelector<HTMLElement>('[role="status"]')!.textContent =
      `${rows.length} of ${recent.length} recent`;
    list.innerHTML =
      rows.map((entry) => requestRow(entry, entry.index, filters.crawlers)).join("") ||
      (filters.crawlers
        ? '<div class="fd-empty">No matching AI crawler requests in recent traffic. Try another filter or switch to All traffic.</div>'
        : '<div class="fd-empty">No requests match the current filter.</div>');
  }
  search.oninput = () => {
    filters.query = search.value;
    update();
  };
  panel.onclick = (event) => {
    const button = (event.target as Element).closest("button");
    if (!button || button.hasAttribute("data-copy")) return;
    const dimension = button.dataset.dimension as Dimension | undefined;
    const remove = button.dataset.remove as Dimension | "path" | undefined;
    const { trafficView, crawlPath, crawlClient } = button.dataset;
    const key = dimensions.find((name) => button.hasAttribute(`data-traffic-${name}`));
    if (trafficView) {
      const crawlers = trafficView === "crawlers";
      if (crawlers === filters.crawlers) return;
      filters.crawlers = crawlers;
      filters.path = "";
      filters.selected = {};
    } else if (crawlPath && crawlClient) {
      filters.path = crawlPath;
      filters.selected.client = crawlClient;
    } else if (crawlPath) filters.path = filters.path === crawlPath ? "" : crawlPath;
    else if (crawlClient) {
      if (filters.selected.client === crawlClient) delete filters.selected.client;
      else filters.selected.client = crawlClient;
    } else if (dimension) filters.dimension = dimension;
    else if (remove === "path") filters.path = "";
    else if (remove) delete filters.selected[remove];
    else if (button === errors) filters.errors = !filters.errors;
    else if (button === slow) filters.slow = !filters.slow;
    else if (button === clear) {
      Object.assign(filters, trafficFilters(), {
        dimension: filters.dimension,
        crawlers: filters.crawlers,
      });
      search.value = "";
    } else if (key) {
      const value = button.getAttribute(`data-traffic-${key}`)!;
      if (value === filters.selected[key] || (key === "category" && value === "all"))
        delete filters.selected[key];
      else filters.selected[key] = value;
    }
    update();
    if (button === clear || remove) search.focus();
    else if (crawlPath && crawlClient) list.querySelector("summary")?.focus();
    else if (crawlPath || crawlClient) {
      const replacement = [...report.querySelectorAll("button")].find(
        (next) => next.dataset.crawlPath === crawlPath && next.dataset.crawlClient === crawlClient,
      );
      (replacement ?? search).focus();
    } else if (key) {
      const attribute = `data-traffic-${key}`;
      const replacement = [...columns.querySelectorAll<HTMLButtonElement>(`[${attribute}]`)].find(
        (next) => next.getAttribute(attribute) === button.getAttribute(attribute),
      );
      (replacement ?? search).focus();
    }
  };
  update();
}
