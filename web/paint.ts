/** Finds what to colour in a query or an answer. What it doesn't know stays plain, so a query that is half written looks right too. */
import type { Language } from "./programs";

export type Paint = "comment" | "name" | "text" | "variable" | "number" | "keyword";
/** Characters that stand together on one line, and their colour. */
export type Piece = [text: string, paint?: Paint];

/** One pattern made of several. The first that fits wins, so an address may hold a # and a text a ?. */
const either = (parts: Partial<Record<Paint | "word", RegExp>>) => new RegExp(Object.entries(parts).map(([name, { source }]) => `(?<${name}>${source})`).join("|"), "gu");
const number = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const statements = either({
  comment: /#.*/,
  // Addresses, names with a prefix, and languages.
  name: /<[^<>"{}|^`\\\s]*>|(?:[\p{L}_][\p{L}\p{N}_.-]*)?:(?:[\p{L}\p{N}_:%-]|\.(?=[\p{L}\p{N}_:%-])|\\.)*|@[a-zA-Z][\w-]*/u,
  // One that is never closed goes on to the end of its line, or of everything.
  text: /"""(?:\\[^]|[^\\])*?(?:"""|$)|'''(?:\\[^]|[^\\])*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/u,
  variable: /[?$][\p{L}\p{N}_]+/u, number, word: /[\p{L}_][\p{L}\p{N}_]*/u,
});
const PATTERNS = {
  sparql: statements,
  /** An answer in Turtle is written like the inside of a SPARQL query. */
  ttl: statements,
  graphql: either({
    comment: /#.*/, text: /"""(?:\\"""|[^])*?(?:"""|$)|"(?:\\.|[^"\\\n])*"?/, variable: /[$@]\w+/, number,
    // Arguments, other names for a field, and types.
    name: /\w+(?=\s*:)|(?<=\bon )\w+/, word: /\w+/,
  }),
  json: either({ name: /"(?:\\.|[^"\\\n])*"(?=:)/, text: /"(?:\\.|[^"\\\n])*"?/, number, word: /\w+/ }),
};
type Written = Language | keyof typeof PATTERNS;

/** The words that a language has. Any other word stays plain, so a slip stands out. */
const SPARQL = new Set(`a abs as asc ask avg base bind bnode bound by ceil coalesce concat construct contains count datatype day desc describe distinct encode_for_uri
  exists false filter floor from graph group group_concat having hours if in iri isblank isiri isliteral isnumeric istriple isuri lang langmatches lcase limit max md5 min
  minus minutes month named not now object offset optional order predicate prefix rand reduced regex replace round sameterm sample seconds select separator service sha1
  sha256 sha384 sha512 silent str strafter strbefore strdt strends strlang strlen strstarts struuid subject substr sum timezone triple true tz ucase undef union uri uuid
  values where year`.split(/\s+/));
const VALUES = ["true", "false", "null"];
const WORDS: Record<Written, Set<string>> = { sparql: SPARQL, ttl: SPARQL, graphql: new Set(["query", "fragment", "on", ...VALUES]), json: new Set(VALUES) };

/** The same text, line by line, in pieces of one colour. */
export function paint(text: string, language: Written): Piece[][] {
  const lines: Piece[][] = [[]];
  const add = (text: string, paint?: Paint) => text.split("\n").forEach((part, i) => {
    if (i) lines.push([]);
    if (part) lines.at(-1)!.push([part, paint]);
  });
  let end = 0;
  for (const { 0: found, index, groups } of text.matchAll(PATTERNS[language])) {
    const kind = Object.keys(groups!).find(name => groups![name] !== undefined) as Paint | "word";
    if (kind === "word" && !WORDS[language].has(found.toLowerCase())) continue;
    add(text.slice(end, index));
    add(found, kind === "word" ? "keyword" : kind);
    end = index + found.length;
  }
  add(text.slice(end));
  return lines;
}
