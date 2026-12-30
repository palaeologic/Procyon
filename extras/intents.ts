import type { Direction, Fact, Item, Pattern, RequestV1 } from "../contract";

export interface Vocabulary {
  types: Item[];
  relationships: Item[];
}
export type Intent = Omit<Pattern, "limit" | "cursor">;
export type Choice = { predicate: string; direction: Direction };

/** Interpret only labels in this reader's current vocabulary. Ambiguity never picks a winner. */
function resolve(terms: Item[], text: string, plural = false) {
  const name = text.toLowerCase().replace(/ records?$/, "").trim();
  const candidates = terms.filter(term => {
    const label = term.label.toLowerCase();
    return name === label || plural && name === label + "s";
  });
  return candidates.length === 1 ? candidates[0].id : undefined;
}

// A finite grammar for distinct-neighbour thresholds. Only the resulting typed intent
// crosses the network. The original sentence and unrecognised tokens stay local.
export function interpret(input: string, vocabulary: Vocabulary): Intent | undefined {
  if (input.length > 240) return;
  const sentence = input.toLowerCase().trim().replace(/[?.]$/, "").replace(/\s+/g, " ");
  const ask = /^(?:which|find|list|show(?: me)?) (.+?) (?:with|have|having) (.+)$/.exec(sentence);
  if (!ask) return;
  const type = resolve(vocabulary.types, ask[1], true);
  const count = /^(?:at least ([1-9]\d{0,6})|([1-9]\d{0,6}) or more) (.+?) (?:via|through|using) (.+)$/.exec(ask[2]);
  if (!type || !count) return;
  const min = Number(count[1] ?? count[2]);
  const predicate = resolve(vocabulary.relationships, count[4]);
  if (!predicate || min > 1_000_000) return;
  const links = /^(?:(incoming|outgoing) )?(?:links?|connections?)(?: (to|from) (.+))?$/.exec(count[3]);
  if (links?.[1] === "incoming" && links[2] === "to" ||
      links?.[1] === "outgoing" && links[2] === "from") return;
  const direction = links?.[1] === "incoming" || links?.[2] === "from" ? "in" : "out";
  const target = links ? links[3] : count[3];
  const targetType = target && resolve(vocabulary.types, target, true);
  if (target && !targetType) return;
  return { type, min, predicate, direction, ...(targetType ? { targetType } : {}) };
}

export function asQuestion(intent: Intent, vocabulary: Vocabulary) {
  const { type, targetType, predicate, min, direction } = intent;
  const start = vocabulary.types.find(t => t.id === type)?.label;
  const relation = vocabulary.relationships.find(t => t.id === predicate)?.label;
  const target = vocabulary.types.find(t => t.id === targetType)?.label;
  const toward = direction === "in" ? "from" : "to";
  const links = min === 1 ? "link" : "links";
  const detail = target ? links + " " + toward + " " + target : (direction === "in" ? "incoming " : "outgoing ") + links;
  return `Which ${start} records have at least ${min} ${detail} via ${relation}?`;
}

/** Schema hints guide the builder. An absent domain or range is never evidence of missing data. */
export function suggestions(type: string, definitions: Fact[], relationships: Item[]): Choice[] {
  const choices = new Map<string, Choice>();
  const predicates = new Set(relationships.map(t => t.id));
  for (const fact of definitions) {
    if (typeof fact.object === "string" || fact.object.id !== type || !predicates.has(fact.subject.id)) continue;
    const predicate = fact.subject.id;
    const direction = fact.predicate.id === "domain" ? "out" : fact.predicate.id === "range" ? "in" : undefined;
    if (direction) choices.set(direction + ":" + predicate, { direction, predicate });
  }
  return [...choices.values()].sort((a, b) => Number(a.direction === "in") - Number(b.direction === "in"));
}

export function generated(intent: Intent): RequestV1<"pattern"> {
  return { v: 1, op: "pattern", input: { ...intent, limit: 25 } };
}
