import { describe, expect, test } from "bun:test";
import type { Item } from "../contract/explorer";
import { cardOf, clipped } from "./canvas";
import { looks } from "./parts";

const lookOf = looks([]);
const nameOf = (label: string) => cardOf({ id: "x", label } as Item, lookOf({ category: "entity" } as Item), false);

describe("the name on a card", () => {
  test("breaks between words, and keeps an ordinary word with a hyphen whole", () => {
    expect(nameOf("CD3").label).toBe("CD3");
    expect(nameOf("Anti-CD3 Q3-17").label).toBe("Anti-CD3\nQ3-17");
  });

  test("breaks a word that is wider than the card after a hyphen or underscore, or wherever it must", () => {
    expect(clipped("sample_long-identifier", 10, 80, 3)).toBe("sample_long-\nidentifier");
    expect(clipped("a".repeat(30), 10, 80, 3)).toBe(["a".repeat(14), "a".repeat(14), "aa"].join("\n"));
    // Smaller letters are better than a word in two pieces.
    expect(nameOf("hematopoietic cell")).toMatchObject({ label: "hematopoietic\ncell", size: 10 });
  });

  test("gets smaller letters before anything is left out, and then says that something is", () => {
    const [short, long, longest] = ["Dendritic cell", "Helper and cytotoxic T cells", "A second look at the regulatory T cells of the small intestine"].map(nameOf);
    expect(short.size).toBeGreaterThan(long.size);
    expect(long.label.replaceAll("\n", " ")).toBe("Helper and cytotoxic T cells");
    expect(longest.label.split("\n")).toHaveLength(3);
    expect(longest.label).toEndWith("…");
  });

  test("survives a name without any letters to break at", () => {
    for (const label of ["", " ", "-", "___________________________", "🧬".repeat(20)]) expect(nameOf(label).label.split("\n").length).toBeLessThanOrEqual(3);
  });
});
