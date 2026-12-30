import type { Direction, Filters, Inputs } from "./contract.ts";

export interface View {
  seed: string;
  steps: (Filters & { id: string; predicate: string; direction: Direction; pages: number })[];
  layout: "radial" | "layers" | "grid";
  table: boolean;
  path?: Inputs["path"];
  evidence?: string;
}
