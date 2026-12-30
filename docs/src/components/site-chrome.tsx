import {
  ArrowRight,
  ArrowUpRight,
  Blocks,
  BookOpen,
  BookOpenText,
  ExternalLink,
  FileText,
  GitFork,
  Layers3,
  Menu,
  Newspaper,
  Network,
  X,
} from "./icons";
import type { LucideIcon } from "lucide-react";
import githubIconUrl from "simple-icons/icons/github.svg?url";
import xIconUrl from "simple-icons/icons/x.svg?url";
import farmingLabsLogoUrl from "../assets/farming-labs-logo-dark.svg?url";
import { ANNOUNCED_POST_HREF } from "../lib/announcement";
import { HolidayMark } from "./holiday";
import { formatCount, NO_READING, useScrambledText, useSiteStats } from "./site-stats";

const headerActionClass =
  "h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-l border-white/12 font-mono text-[10px] font-normal uppercase tracking-normal transition-colors duration-150 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white";

const githubUrl = "https://github.com/farming-labs/farm.js";
// The Farming Labs X account, as listed in the site's Organization `sameAs` (farm.config.ts).
const xUrl = "https://x.com/farming_labs";

// A square, icon-only cell with the same border and hover as the other header cells.
const iconLinkClass =
  "group grid size-11 shrink-0 place-items-center border-l border-white/12 transition-colors duration-150 hover:bg-white/[0.035] focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white";

const navItems = [
  {
    index: "01",
    label: "Guide",
    href: "/docs/getting-started",
    icon: BookOpen,
  },
  { index: "02", label: "Migrations", href: "/docs/migrations", icon: GitFork },
  {
    index: "03",
    label: "Integrations",
    href: "/docs/integrations",
    icon: Blocks,
  },
  { index: "04", label: "Resources", href: "/docs", icon: FileText },
  { index: "05", label: "Blog", href: "/blog", icon: Newspaper },
  { index: "06", label: "Agents", href: "/agents", icon: Network },
] as const;

const footerGroups = [
  {
    title: "Framework",
    icon: BookOpen,
    brand: null,
    action: ["Read guide", "/docs/getting-started"],
    links: [
      ["Getting started", "/docs/getting-started"],
      ["Routing", "/docs/routing"],
      ["Blog", "/blog"],
      ["Middleware", "/docs/middleware"],
    ],
  },
  {
    title: "Product",
    icon: Layers3,
    brand: null,
    action: ["Integrations", "/docs/integrations"],
    links: [
      ["Integrations", "/docs/integrations"],
      ["API client", "/docs/api-client"],
      ["Deployment", "/docs/deployment"],
      ["Agent infrastructure", "/agents"],
      ["Agent-ready check", "/agents/check"],
    ],
  },
  {
    title: "Open source",
    icon: GitFork,
    brand: githubIconUrl,
    action: ["View source", "https://github.com/farming-labs/farm.js"],
    links: [
      ["GitHub", "https://github.com/farming-labs/farm.js"],
      ["Design", "/design"],
    ],
  },
] as const;

const companyLinks = [
  ["About", "/about"],
  ["Contact", "/contact"],
  ["Privacy", "/privacy"],
  ["Terms", "/terms"],
] as const;

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

// Decorative and never the largest paint: low priority keeps React from preloading each one.
function BrandIcon({ src, className }: { src: string; className?: string }) {
  return (
    <img
      alt=""
      aria-hidden
      className={cx("brightness-0 invert", className)}
      decoding="async"
      fetchPriority="low"
      src={src}
    />
  );
}

function GithubIcon({ className }: { className?: string }) {
  return <BrandIcon className={className} src={githubIconUrl} />;
}

function HeaderIconLink({ href, label, src }: { href: string; label: string; src: string }) {
  return (
    <a aria-label={label} className={iconLinkClass} href={href} title={label}>
      <BrandIcon
        className="size-3.5 opacity-48 transition-opacity duration-150 group-hover:opacity-100"
        src={src}
      />
    </a>
  );
}

// GitHub stars as a nav cell, in the nav's "01 / Guide" grammar: icon / 684 stars. The count
// reads NO_READING until it arrives, then scrambles into it, and again on hover or focus. The
// count and label keep room for a four-character count, so the header never shifts.
function GithubStars({ stars }: { stars: number | null | undefined }) {
  const count = typeof stars === "number" ? formatCount(stars) : undefined;
  const { ref, replay } = useScrambledText(count);
  return (
    <a
      aria-label={count ? `Farm.js on GitHub, ${count} stars` : "Open Farm.js on GitHub"}
      className={cx(
        headerActionClass,
        "group hidden px-4 text-white/48 hover:bg-white/[0.035] hover:text-white xl:flex",
      )}
      href={githubUrl}
      onFocus={replay}
      onPointerEnter={replay}
      title="GitHub stars"
    >
      <GithubIcon className="size-3.5 opacity-48 transition-opacity duration-150 group-hover:opacity-100" />
      <span aria-hidden className="text-white/18">
        /
      </span>
      <span className="flex min-w-[10ch] items-center gap-1.5">
        <span
          aria-hidden
          className="normal-case tabular-nums text-white/72 transition-colors duration-150 group-hover:text-white [&>span]:transition-opacity [&>span]:duration-150 [&>span]:ease-out [&>[data-settled=false]]:opacity-35"
          ref={ref}
        >
          {NO_READING}
        </span>
        <span>Stars</span>
      </span>
    </a>
  );
}

export function IndexedLabel({
  index,
  icon: Icon,
  label,
}: {
  index: string;
  icon?: LucideIcon;
  label: string;
}) {
  return (
    <span className="farm-indexed-label font-mono">
      <span aria-hidden>{index}</span>
      <span aria-hidden className="text-white/18">
        /
      </span>
      {Icon ? <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.5} /> : null}
      <span className="truncate">{label}</span>
    </span>
  );
}

function Wordmark({ className }: { className?: string }) {
  return (
    <a
      aria-label="Farm.js home"
      className={cx(
        "shrink-0 font-mono font-normal uppercase tracking-normal text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white",
        className,
      )}
      href="/"
    >
      FARM<span className="text-white/52">.JS</span>
    </a>
  );
}

function FarmingLabsBrand() {
  return (
    <a
      aria-label="Farming Labs brand assets"
      className="flex shrink-0 items-center text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
      href="https://www.farming-labs.dev/brand"
      title="Farming Labs brand"
    >
      <img alt="" aria-hidden className="h-[19px] w-auto" src={farmingLabsLogoUrl} />
    </a>
  );
}

function BrandLockup({ holiday = false }: { holiday?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <FarmingLabsBrand />
      <Wordmark className="text-[11px]" />
      {holiday ? <HolidayMark /> : null}
    </div>
  );
}

export function AnnouncementBar() {
  return (
    <div className="farm-announcement flex min-h-7 flex-wrap items-center justify-center gap-x-2 border-b border-white/12 px-4 font-mono text-[10px] font-normal uppercase tracking-normal">
      <span>Farm.js 0.2 is out</span>
      <a
        className="inline-flex min-h-7 shrink-0 items-center text-white/80 underline decoration-white/40 underline-offset-2 hover:text-white hover:decoration-white active:text-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        href={ANNOUNCED_POST_HREF}
      >
        Read the post
      </a>
    </div>
  );
}

export function SiteHeader({ activePage }: { activePage?: "blog" | "agents" }) {
  const stats = useSiteStats();
  return (
    <header className="farm-full-rule sticky top-0 z-50 bg-black/94 backdrop-blur-xl">
      <div className="flex h-11 w-full items-stretch">
        <div className="flex shrink-0 items-center px-4 max-[20rem]:px-1.5 sm:px-7">
          <BrandLockup holiday />
        </div>

        <nav
          aria-label="Primary navigation"
          className="hidden min-w-0 flex-1 items-stretch border-l border-white/12 xl:flex"
        >
          {navItems.map((item) => (
            <a
              key={item.label}
              aria-current={activePage && item.href === `/${activePage}` ? "page" : undefined}
              className="farm-nav-link font-mono"
              href={item.href}
            >
              <IndexedLabel index={item.index} icon={item.icon} label={item.label} />
            </a>
          ))}
        </nav>

        <div className="ml-auto flex shrink-0 items-stretch">
          <HeaderIconLink href={xUrl} label="Farming Labs on X" src={xIconUrl} />
          <GithubStars stars={stats?.stars} />
          <div className="xl:hidden">
            <HeaderIconLink href={githubUrl} label="Farm.js on GitHub" src={githubIconUrl} />
          </div>
          <a
            className={cx(
              headerActionClass,
              "flex px-3 text-white/80 hover:bg-white/[0.035] hover:text-white active:bg-white/[0.07] max-[20rem]:px-1.5",
            )}
            href="https://app.farmjs.dev/sign-in"
          >
            Sign in
            <ArrowUpRight
              aria-hidden
              className="hidden size-3.5 min-[22rem]:block"
              strokeWidth={1.5}
            />
          </a>
          <a
            className={cx(
              headerActionClass,
              "hidden bg-white bg-clip-padding px-5 text-black hover:bg-white/88 xl:inline-flex",
            )}
            href="/docs"
          >
            <BookOpenText aria-hidden className="size-3.5" strokeWidth={1.6} />
            Docs
          </a>
          <details className="group relative border-l border-white/12 xl:hidden">
            <summary className="grid size-11 cursor-pointer list-none place-items-center text-white transition-colors hover:bg-white/[0.04] [&::-webkit-details-marker]:hidden">
              <span className="sr-only">Open navigation</span>
              <Menu aria-hidden className="size-4 group-open:hidden" strokeWidth={1.5} />
              <X aria-hidden className="hidden size-4 group-open:block" strokeWidth={1.5} />
            </summary>
            <nav
              aria-label="Mobile navigation"
              className="absolute -right-px top-11 w-screen overflow-hidden border-x border-b border-white/14 bg-black shadow-2xl shadow-black/60"
            >
              {[...navItems, { index: "07", label: "Docs", href: "/docs", icon: BookOpenText }].map(
                (item) => (
                  <a
                    key={item.label}
                    aria-current={activePage && item.href === `/${activePage}` ? "page" : undefined}
                    className="farm-menu-link font-mono"
                    href={item.href}
                  >
                    <IndexedLabel index={item.index} icon={item.icon} label={item.label} />
                  </a>
                ),
              )}
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

type FooterLink = readonly [label: string, href: string];

function FooterActionLink({
  brand,
  href,
  icon: Icon,
  label,
}: {
  brand: string | null;
  href: string;
  icon: LucideIcon;
  label: string;
}) {
  const DirectionIcon = href.startsWith("http") ? ArrowUpRight : ArrowRight;

  return (
    <a className="farm-footer-row group font-mono" href={href}>
      <span className="flex min-w-0 items-center gap-2">
        {brand ? (
          <BrandIcon className="size-3.5 shrink-0 opacity-72" src={brand} />
        ) : (
          <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.5} />
        )}
        <span className="truncate">{label}</span>
      </span>
      <DirectionIcon
        aria-hidden
        className="size-3.5 shrink-0 text-white/30 transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-white/72"
        strokeWidth={1.5}
      />
    </a>
  );
}

function FooterLinksGroup({ title, links }: { title: string; links: readonly FooterLink[] }) {
  return (
    <div className="px-4 py-4 md:min-h-[154px]">
      <h3 className="mb-2 font-mono text-[10px] font-normal uppercase !tracking-[0.04em] text-white/34">
        {title}
      </h3>
      <ul className="grid">
        {links.map(([label, href]) => {
          const DirectionIcon = href.startsWith("http") ? ArrowUpRight : ArrowRight;
          const isGitHub = href.includes("github.com");

          return (
            <li key={label}>
              <a className="farm-footer-link group font-mono" href={href}>
                <span className="flex items-center gap-2">
                  {isGitHub ? <GithubIcon className="size-3.5 opacity-72" /> : null}
                  <span>{label}</span>
                </span>
                <DirectionIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-white/0 transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-white/56"
                  strokeWidth={1.5}
                />
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="w-full">
      <div className="grid grid-cols-1 *:not-first:border-t *:not-first:border-white/12 md:grid-cols-4 md:*:not-first:border-t-0 md:*:not-first:border-l">
        <div>
          <div className="flex h-12 items-center border-b border-white/12 px-4">
            <BrandLockup />
          </div>
          <div className="px-4 py-4 md:min-h-[154px]">
            <p className="max-w-[15rem] font-mono text-[10px] font-normal uppercase leading-5 !tracking-[0.04em] text-white/42">
              The framework for the web and agents
            </p>
          </div>
        </div>
        {footerGroups.map((group) => (
          <div key={group.title}>
            <FooterActionLink
              brand={group.brand}
              href={group.action[1]}
              icon={group.icon}
              label={group.action[0]}
            />
            <FooterLinksGroup links={group.links} title={group.title} />
          </div>
        ))}
      </div>
      <div className="farm-top-rule flex flex-col gap-2 px-4 py-3 font-mono text-[10px] font-normal uppercase !tracking-[0.04em] text-white/34 sm:flex-row sm:items-center sm:justify-between">
        <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>&copy; {new Date().getFullYear()} Farm.js</span>
          {companyLinks.map(([label, href]) => (
            <a
              key={href}
              className="transition-colors duration-150 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              href={href}
            >
              {label}
            </a>
          ))}
        </span>
        <a
          className="inline-flex items-center gap-1.5 transition-colors duration-150 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          href="https://www.farming-labs.dev"
        >
          farming-labs.dev <ExternalLink aria-hidden className="size-3" strokeWidth={1.5} />
        </a>
      </div>
    </footer>
  );
}
