"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

// A compound menu whose parts need the menu around them, as Base UI's and Radix's do: an item
// throws outside its menu.
const MenuContext = createContext<{ open: boolean; toggle: () => void } | null>(null);

export function useMenu() {
  const menu = useContext(MenuContext);
  if (!menu) throw new Error("Menu parts must be rendered inside <MenuRoot>.");
  return menu;
}

export function MenuRoot({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <MenuContext.Provider value={{ open, toggle: () => setOpen(!open) }}>{children}</MenuContext.Provider>
  );
}

export function MenuTrigger({ children }: { children: ReactNode }) {
  const menu = useMenu();
  return (
    <button type="button" aria-expanded={menu.open} onClick={menu.toggle}>
      {children}
    </button>
  );
}

export function MenuItem({ children }: { children: ReactNode }) {
  useMenu();
  return <div role="menuitem">{children}</div>;
}
