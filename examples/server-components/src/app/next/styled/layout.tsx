import type { ReactNode } from "react";
import "./layout.css";

export default function StyledLayout({ children }: { children: ReactNode }) {
  return <div>{children}</div>;
}
