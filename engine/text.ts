const PLAIN = /^[\x20-\x7e]*$/;

/** What search compares. Case, accents, dash styles and compatibility forms don't matter. */
export function fold(text: string): string {
  if (PLAIN.test(text)) return text.toLowerCase();
  return text.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/\p{Pd}/gu, "-")
    .replace(/\s+/gu, " ").toLowerCase();
}

/** Plain text order of these keys puts "Receptor 9" before "Receptor 10". */
export function sortKey(label: string): string {
  return fold(label).replace(/\d+/g, digits => digits.padStart(12, "0"));
}
