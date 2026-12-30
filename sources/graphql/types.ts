/** The types of an API, as it describes them itself. */
import { Unusable } from "../../server/releases.ts";
import { Refused, SIGN_IN, type API } from "./api.ts";

export interface Ref { kind: string; name: string | null; ofType?: Ref | null }
export interface Argument { name: string; type: Ref; defaultValue: string | null }
export interface Field { name: string; description: string | null; type: Ref; args: Argument[] }
export interface Type {
  kind: string; name: string; description: string | null;
  /** Only for a type with fields, an interface or a union, and an enum. */
  fields: Field[] | null; possibleTypes: { name: string }[] | null; enumValues: { name: string; description: string | null }[] | null;
}
/** What a field leads to, once lists and pages are taken apart. */
export interface Shape { type: Type; many: boolean; pages?: "edges" | "nodes" }

const REF = "kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } }";
const SCHEMA = `__schema {
  queryType { name } mutationType { name } subscriptionType { name }
  types {
    kind name description possibleTypes { name } enumValues { name description }
    fields { name description type { ${REF} } args { name defaultValue type { ${REF} } } }
  }
}`;
interface Schema { queryType: { name: string }; mutationType?: { name: string } | null; subscriptionType?: { name: string } | null; types: Type[] }

export async function readTypes(api: API): Promise<Types> {
  try {
    // Many APIs limit how deep a question may go, but not one with the name that every GraphQL tool gives to this one.
    return new Types((await api.ask(SCHEMA, {}, "IntrospectionQuery")).data.__schema as Schema);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.why === "sign-in") throw new Unusable(SIGN_IN);
    const works = await api.ask("__typename").then(() => true, () => false);
    throw new Unusable(works ? "This API answers, but it doesn't describe its types, because introspection is switched off. Ask whoever runs it to allow that for you"
      : "This API doesn't answer questions about its types");
  }
}

/** Names become part of queries, so nothing else than a name may get through. */
const isName = ({ name }: { name: string }) => /^(?!__)[A-Za-z_]\w*$/.test(name);

export class Types {
  /** What can be asked for at the top. */
  readonly roots: Field[];
  readonly objects: Type[];
  private readonly all: Map<string, Type>;

  constructor({ types, queryType, mutationType, subscriptionType }: Schema) {
    this.all = new Map(types.filter(isName).map(type => [type.name, { ...type, fields: type.fields?.filter(isName) ?? null }]));
    this.roots = this.all.get(queryType.name)?.fields ?? [];
    for (const root of [queryType, mutationType, subscriptionType]) if (root) this.all.delete(root.name);
    this.objects = [...this.all.values()].filter(({ kind }) => kind === "OBJECT");
  }

  /** Undefined if the API doesn't describe the type. */
  shape(field: Field): Shape | undefined {
    let ref: Ref | null | undefined = field.type, many = false;
    for (; ref?.ofType; ref = ref.ofType) many ||= ref.kind === "LIST";
    const type = this.all.get(ref?.name ?? "");
    if (!type) return undefined;
    // Relay hands out long lists in pages: `edges { node { … } }`. Others leave the edges out.
    const inside = (type: Type | undefined, name: string) => type?.fields?.find(one => one.name === name);
    if (!inside(type, "pageInfo")) return { type, many };
    const edges = inside(type, "edges"), nodes = inside(type, "nodes");
    const node = inside(edges && this.shape(edges)?.type, "node") ?? nodes;
    const found = node && this.shape(node);
    return found ? { type: found.type, many: true, pages: node === nodes ? "nodes" : "edges" } : { type, many };
  }
}

/** Text, a number, a date or an enum, and not something with fields of its own. */
export const isPlain = ({ fields, possibleTypes }: Type) => !fields && !possibleTypes;
/** The field that tells the records of a type apart: `id`, or else the one that is declared to do so. */
export const keyOf = ({ fields }: Type) => fields?.find(field => field.name === "id" && !asksForMore(field)) ?? fields?.find(field => written(field.type) === "ID!" && !asksForMore(field));
/** Whether a field can't be asked for without knowing more. How many to list is something that Procyon knows. */
export const asksForMore = ({ args }: Field, shape?: Shape) => args.some(({ name, type, defaultValue }) => type.kind === "NON_NULL" && defaultValue === null && !(shape?.pages && name === "first"));
export const argument = ({ args }: Field, ...names: string[]) => names.map(name => args.find(arg => arg.name === name)).find(Boolean);
/** The way a type is written in a query, such as `[ID!]`. */
export const written = ({ kind, name, ofType }: Ref): string => kind === "NON_NULL" ? `${written(ofType!)}!` : kind === "LIST" ? `[${written(ofType!)}]` : name!;
