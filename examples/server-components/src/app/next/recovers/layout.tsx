import type { ReactNode } from "react";
import { Counter } from "../../../components/counter";

export default function RecoversLayout({ children }: { children: ReactNode }) {
  return (
    <div>
      <Counter start={0} label="Layout clicks" />
      {children}
    </div>
  );
}
