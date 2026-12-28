"use client";
import { useRouter } from "@farm.js/core/client";
import { usePathname, useSearchParams } from "@farm.js/core/navigation";

/** The address, as each hook that reads it says. A shared layout keeps it across navigations. */
export function Address() {
  const { pathname } = useRouter();
  const search = useSearchParams().toString();
  return <output data-testid="address">{[pathname, usePathname(), search].join(" ")}</output>;
}
