"use client";

import type { ReactNode } from "react";
import { MenuItem, MenuRoot, MenuTrigger, useMenu } from "./menu-core";

// A styled part over menu-core, and a whole menu built from it. An async page imports MenuStage
// from here (app/compat/menu-stage), and layout-menu.tsx imports MenuPopup.
export function MenuPopup({ children }: { children: ReactNode }) {
  const menu = useMenu();
  return (
    <div role="menu" hidden={!menu.open}>
      {children}
    </div>
  );
}

export function MenuStage({ label }: { label: string }) {
  return (
    <MenuRoot>
      <MenuTrigger>{label}</MenuTrigger>
      <MenuPopup>
        <MenuItem>Staged item</MenuItem>
      </MenuPopup>
    </MenuRoot>
  );
}
