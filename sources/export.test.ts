import { expect, test } from "bun:test";
import { Export } from "./export.ts";

function lab() {
  let text = "";
  const to = new Export("https://example.org/lab/", lines => { text += lines; });
  return { to, lines: () => text.trimEnd().split("\n") };
}

test("a source becomes classes, attributes, links and records", () => {
  const { to, lines } = lab();
  to.about("Example lab", "2026-12-30");
  const marker = to.class("Marker", { label: "Surface marker" });
  const antibody = to.class("Antibody", { label: "Antibody", description: "Binds one marker." });
  const clone = to.attribute(antibody, "clone", { label: "Clone" });
  const target = to.link(antibody, "target", { label: "Target" }, marker);
  const record = to.record(antibody, "42", { label: "Anti-CD4", code: "AB-42" });
  to.value(record, clone, "7");
  to.value(record, to.attribute(antibody, "added on", { label: "Added on" }, "date"), "2026-12-30", "date");
  to.connect(record, target, to.address(marker, "7"));
  expect(lines()).toContain("<https://example.org/lab/> <http://purl.org/dc/terms/title> \"Example lab\" .");
  expect(lines()).toContain("<https://example.org/lab/terms#Antibody_target> <http://www.w3.org/2000/01/rdf-schema#range> <https://example.org/lab/terms#Marker> .");
  expect(lines()).toContain("<https://example.org/lab/id/Antibody-42> <https://example.org/lab/terms#Antibody_clone> \"7\" .");
  expect(lines()).toContain("<https://example.org/lab/id/Antibody-42> <https://example.org/lab/terms#Antibody_added_on> \"2026-12-30\"^^<http://www.w3.org/2001/XMLSchema#date> .");
  expect(lines()).toContain("<https://example.org/lab/id/Antibody-42> <https://example.org/lab/terms#Antibody_target> <https://example.org/lab/id/Marker-7> .");
  for (const line of lines()) expect(line).toMatch(/^<[^<>\s]+> <[^<>\s]+> (<[^<>\s]+>|"([^"\\]|\\.)*"(\^\^<[^<>\s]+>)?) \.$/);
});

test("no name, key or text can break out of its place", () => {
  const { to, lines } = lab();
  const odd = to.class("odd> <x", { label: "Quote \" back\\slash\nand line" });
  to.record(odd, "1> <y> \"z", { label: "Half \ud800 of a character\u0000" });
  expect(lines()).toHaveLength(4);
  for (const line of lines()) expect(line).toMatch(/^<[^<>\s"]+> <[^<>\s"]+> (<[^<>\s"]+>|"([^"\\]|\\.)*") \.$/);
  expect(() => new Export("https://example.org/lab", () => {})).toThrow("slash");
  expect(() => new Export("file:///etc/", () => {})).toThrow("slash");
});
