/**
 * SQL that is put together from pieces. A value stays beside the text and is always bound, so
 * nothing that comes from data or from a reader can become part of a statement.
 */
export type Kind = "postgres" | "mysql" | "sqlite";
export type Value = string | number | bigint | null;
type Piece = string | { name: string } | { value: Value };

export class Sql {
  constructor(readonly pieces: readonly Piece[]) {}
}

/** Text and other pieces go in as they are. Everything else is a value, also a string. */
export function sql(texts: TemplateStringsArray, ...parts: (Sql | Value)[]): Sql {
  return new Sql(texts.flatMap((text, i): Piece[] => {
    if (i === parts.length) return [text];
    const part = parts[i];
    return [text, ...part instanceof Sql ? part.pieces : [{ value: part }]];
  }));
}

/** A table or column, quoted. The driver has a helper for this, but it takes a dot in a name for a schema. */
export const name = (...path: string[]) => join(path.map(one => new Sql([{ name: one }])), ".");

/** `between` is part of the statement, so it is only ever written in code. */
export const join = (parts: readonly Sql[], between: string) =>
  new Sql(parts.flatMap((part, i): readonly Piece[] => i ? [between, ...part.pieces] : part.pieces));
export const list = (values: readonly Value[]) => join(values.map(value => sql`${value}`), ", ");

export const NOTHING = sql`1 = 0`;
export const all = (conditions: readonly Sql[]) => conditions.length ? sql`(${join(conditions, " AND ")})` : sql`1 = 1`;
export const any = (conditions: readonly Sql[]) => conditions.length ? sql`(${join(conditions, " OR ")})` : NOTHING;

/** What the database gets: the text with a place for each value, and the values. */
export function render({ pieces }: Sql, kind: Kind): { text: string; values: Value[] } {
  const quote = kind === "mysql" ? "`" : '"';
  const values: Value[] = [];
  const text = pieces.map(piece => {
    if (typeof piece === "string") return piece;
    if ("name" in piece) return quote + piece.name.replaceAll(quote, quote + quote) + quote;
    values.push(piece.value);
    return kind === "postgres" ? "$" + values.length : "?";
  }).join("");
  return { text, values };
}
