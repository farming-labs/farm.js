"use client";

import { useState } from "react";
import { MenuItem, MenuRoot, MenuTrigger } from "./menu-core";
import { MenuPopup } from "./menu-kit";

// State of its own, as a filter sidebar has, so the server cannot render it as a server component.
export function LayoutMenu() {
  const [picked, setPicked] = useState(0);
  return (
    <MenuRoot>
      <MenuTrigger>Layout menu</MenuTrigger>
      <MenuPopup>
        <MenuItem>Layout item</MenuItem>
      </MenuPopup>
      <button type="button" onClick={() => setPicked(picked + 1)}>
        Picked {picked}
      </button>
    </MenuRoot>
  );
}
