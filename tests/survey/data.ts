/**
 * An invented survey, for what the demo has nothing of: numbers worth adding up, places for a
 * map and a long chain. The cities are real. Every sample, antibody and number is made up.
 */
import { Export } from "../../sources/export.ts";

export const BASE = "https://example.org/survey/";
const SITES: [name: string, country: string, continent: string, latitude: string, longitude: string][] = [
  ["Basel", "Switzerland", "Europe", "47.5596", "7.5886"], ["Zürich", "Switzerland", "Europe", "47.3769", "8.5417"],
  ["Geneva", "Switzerland", "Europe", "46.2044", "6.1432"], ["Lisbon", "Portugal", "Europe", "38.7223", "-9.1393"],
  ["Porto", "Portugal", "Europe", "41.1579", "-8.6291"], ["Reykjavík", "Iceland", "Europe", "64.1466", "-21.9426"],
  ["Nairobi", "Kenya", "Africa", "-1.2921", "36.8219"], ["Cape Town", "South Africa", "Africa", "-33.9249", "18.4241"],
  ["Kyoto", "Japan", "Asia", "35.0116", "135.7681"], ["Hanoi", "Viet Nam", "Asia", "21.0278", "105.8342"],
  ["Toronto", "Canada", "North America", "43.6532", "-79.3832"], ["Quito", "Ecuador", "South America", "-0.1807", "-78.4678"],
  ["Valparaíso", "Chile", "South America", "-33.0472", "-71.6127"], ["Wellington", "New Zealand", "Oceania", "-41.2866", "174.7756"],
];
const ISOTYPES = ["IgG1", "IgG2a", "IgG2b", "IgM"];
const number = (n: number, digits = 3) => String(n).padStart(digits, "0");
/** A day in 2026, counted from the first of January. */
const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

/** N-Triples for the definitions, for the records everyone sees, and for a partner's, which only the reviewer does. */
export function survey() {
  const files = { definitions: "", samples: "", partner: "" };
  let file: keyof typeof files = "definitions";
  const to = new Export(BASE, lines => { files[file] += lines; });

  const country = to.class("Country", { label: "Country" });
  const site = to.class("Site", { label: "Site", description: "Where samples are taken." });
  const sample = to.class("Sample", { label: "Sample", description: "One tube, taken at one site or pooled from two." });
  const antibody = to.class("Antibody", { label: "Antibody" });
  const staining = to.class("Staining", { label: "Staining", description: "One sample treated with one antibody." });
  const passage = to.class("Passage", { label: "Passage", description: "Cells moved to a fresh dish, grown from the passage before." });
  const continent = to.attribute(country, "continent", { label: "Continent" });
  const [latitude, longitude] = ["Latitude", "Longitude"].map(label => to.attribute(site, label.toLowerCase(), { label }, "decimal"));
  const liesIn = to.link(site, "country", { label: "Lies in" }, country);
  const takenAt = to.link(sample, "site", { label: "Taken at" }, site);
  const takenOn = to.attribute(sample, "taken_on", { label: "Taken on" }, "date");
  const volume = to.attribute(sample, "volume", { label: "Volume", description: "In millilitres." }, "decimal");
  const storage = to.attribute(sample, "storage", { label: "Storage temperature", description: "In degrees Celsius." }, "integer");
  const status = to.attribute(sample, "status", { label: "Status" });
  const isotype = to.attribute(antibody, "isotype", { label: "Isotype" });
  const ofSample = to.link(staining, "sample", { label: "Of sample" }, sample);
  const withAntibody = to.link(staining, "antibody", { label: "With antibody" }, antibody);
  const dilution = to.attribute(staining, "dilution", { label: "Dilution", description: "One part in this many, or “neat” for undiluted." });
  const grownFrom = to.link(passage, "passage", { label: "Grown from" }, passage);
  const startedFrom = to.link(passage, "sample", { label: "Started from" }, sample);

  const land = (name: string, where: string) => to.value(to.record(country, name.replace(" ", ""), { label: name }), continent, where);
  const place = (key: number, name: string, at: Partial<Record<"country" | "latitude" | "longitude", string>>) => {
    const record = to.record(site, String(key), { label: name, code: `S-${number(key, 2)}` });
    if (at.country) to.connect(record, liesIn, to.address(country, at.country.replace(" ", "")));
    if (at.latitude) to.value(record, latitude, at.latitude, "decimal");
    if (at.longitude) to.value(record, longitude, at.longitude, "decimal");
  };
  const tube = (key: number, sites: number[]) => {
    const record = to.record(sample, String(key), { label: `Sample ${number(key)}` });
    for (const one of sites) to.connect(record, takenAt, to.address(site, String(one)));
    to.value(record, takenOn, day(key * 5), "date");
    if (key % 8) to.value(record, volume, ((key % 7 + 1) / 10).toFixed(1), "decimal");
    to.value(record, storage, key % 3 ? "-80" : "-20", "integer");
    to.value(record, status, key % 4 ? "Stored" : "Used up");
    return record;
  };

  file = "samples";
  for (const [name, where] of new Map(SITES.map(([, name, where]) => [name, where]))) land(name, where);
  SITES.forEach(([name, country, , latitude, longitude], i) => place(i + 1, name, { country, latitude, longitude }));
  // Two that can't be on a map: one lacks a longitude, and the other's latitude doesn't exist.
  place(15, "Mobile unit", { latitude: "46.9" });
  place(16, "Old depot", { latitude: "97.1", longitude: "4.2" });
  // The first sites get the most samples. One sample is pooled from two sites, and one has none.
  for (let i = 1; i <= 60; i++) tube(i, i === 7 ? [1, 4] : i === 13 ? [] : [Math.floor((i * i % 97) / 97 * (i % 3 ? 5 : 16)) + 1]);
  for (let i = 1; i <= 8; i++) to.value(to.record(antibody, String(i), { label: `Antibody ${number(i, 2)}`, code: `AB-${number(i, 2)}` }), isotype, ISOTYPES[i % 4]);
  for (let i = 1; i <= 40; i++) {
    const record = to.record(staining, String(i), { label: `Staining ${number(i)}` });
    to.connect(record, ofSample, to.address(sample, String(i)));
    to.connect(record, withAntibody, to.address(antibody, String(i * 3 % 8 + 1)));
    if (i % 9) to.value(record, dilution, i % 13 ? String([50, 100, 200, 400][i % 4 + (i % 5 ? 0 : -1)] ?? 800) : "neat");
  }
  for (let i = 1; i <= 21; i++) {
    const record = to.record(passage, String(i), { label: `Passage ${number(i, 2)}` });
    to.connect(record, i > 1 ? grownFrom : startedFrom, i > 1 ? to.address(passage, String(i - 1)) : to.address(sample, "1"));
  }

  // A partner's site and samples, a second site for a sample that everyone knows, and a short cut past the passages.
  file = "partner";
  land("Norway", "Europe");
  place(17, "Tromsø", { country: "Norway", latitude: "69.6492", longitude: "18.9553" });
  for (let i = 61; i <= 65; i++) tube(i, [17]);
  const known = to.record(sample, "2", { label: "Sample 002" });
  to.connect(known, takenAt, to.address(site, "17"));
  to.connect(to.record(passage, "20", { label: "Passage 20" }), startedFrom, known);
  return files;
}
