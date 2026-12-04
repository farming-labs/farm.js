"use client";

import { useEffect, useRef, useState } from "react";
import {
  docsVersionBadge,
  docsVersionHref,
  docsVersions,
  type DocsVersion,
} from "../lib/docs-versions";
import { Check, ChevronsUpDown } from "./icons";

function label(version: DocsVersion) {
  return `v${version.line}`;
}

/**
 * The version picker at the top of the docs sidebar. Each docs root renders it with its own line.
 * It is a native disclosure, so it opens and its links work before hydration. The links point at
 * each line's first page until it opens, then at the same page in that line.
 */
export function DocsVersionSelect({ line }: { line: string }) {
  const current = docsVersions.find((version) => version.line === line) ?? docsVersions[0]!;
  const currentBadge = docsVersionBadge(current);
  const ref = useRef<HTMLDetailsElement>(null);
  const [pathname, setPathname] = useState<string>();

  useEffect(() => {
    const details = ref.current;
    if (!details) return;
    const close = () => {
      details.open = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!details.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !details.open) return;
      close();
      details.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    details.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      details.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <details
      ref={ref}
      className="farm-docs-version"
      onToggle={(event) => {
        if (event.currentTarget.open) setPathname(window.location.pathname);
      }}
    >
      <summary
        aria-label={`Docs version: ${label(current)}${currentBadge ? ` (${currentBadge})` : ""}`}
      >
        <span className="farm-docs-version-kicker" aria-hidden>
          Version
        </span>
        <span className="farm-docs-version-current" aria-hidden>
          {label(current)}
          {currentBadge ? <span className="farm-docs-version-badge">{currentBadge}</span> : null}
        </span>
        <ChevronsUpDown aria-hidden className="farm-docs-version-chevron" strokeWidth={1.5} />
      </summary>
      <ul className="farm-docs-version-menu">
        {docsVersions.map((version) => {
          const active = version === current;
          const badge = docsVersionBadge(version);
          return (
            <li key={version.line}>
              <a
                href={pathname ? docsVersionHref(pathname, version) : version.path}
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  if (ref.current) ref.current.open = false;
                }}
              >
                <span className="farm-docs-version-line">
                  {label(version)}
                  {badge ? <span className="farm-docs-version-badge">{badge}</span> : null}
                </span>
                <span className="farm-docs-version-release">{version.release}</span>
                {active ? (
                  <Check aria-hidden className="farm-docs-version-check" strokeWidth={1.5} />
                ) : null}
              </a>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
