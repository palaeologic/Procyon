/** Questions to start from. They are made from what this reader can see, so they always have an answer. */
import type { GraphQLSchema, GraphQLObjectType } from "graphql";
import { TYPE } from "../contract/release.ts";
import type { Example } from "../contract/session.ts";
import { Names } from "./names.ts";
import { ENTITY, type Scope } from "./scope.ts";

const RDFS = "PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>", RDF = "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>", PROV = "PREFIX prov: <http://www.w3.org/ns/prov#>";

export function examples(scope: Scope, schema: GraphQLSchema): Example[] {
  const { at } = scope, names = new Names(scope);
  const sparql = (title: string, query: string): Example => ({ language: "sparql", title, query });
  const graphql = (title: string, query: string): Example => ({ language: "graphql", title, query });
  const found = [
    sparql("Classes, attributes and links you can use", `${RDFS}
${RDF}

SELECT ?name ?address ?meaning {
  VALUES ?kind { rdfs:Class rdf:Property }
  ?address a ?kind ; rdfs:label ?name .
  OPTIONAL { ?address <http://purl.org/dc/terms/description> ?meaning }
}
ORDER BY ?name`),
    graphql("What you can ask for", `{
  __schema {
    queryType {
      fields { name description }
    }
  }
}`),
  ];

  const recorded = busiest(scope, "records");
  if (recorded) {
    const { type, relationship } = recorded, [kind, link] = [at.labels[type], at.labels[relationship]];
    found.push(sparql(`Records of the class “${kind}” with the most links called “${link}”`, `${RDFS}

SELECT ?record ?name (COUNT(DISTINCT ?other) AS ?links) {
  ?class rdfs:label ${JSON.stringify(kind)} .
  ?link rdfs:label ${JSON.stringify(link)} .
  ?record a ?class ; rdfs:label ?name ; ?link ?other .
}
GROUP BY ?record ?name
ORDER BY DESC(?links) ?name
LIMIT 20`), graphql(`Records of the class “${kind}” with their links called “${link}”`, `{
  ${names.list(type)}(first: 10) {
    total
    records {
      id
      label
      ${field(type, relationship)}(first: 5) {
        total
        records { id label }
      }
    }
    next
  }
}`));
  }

  const calculated = busiest(scope, "conclusions");
  if (calculated) {
    const { type, relationship } = calculated, link = at.labels[relationship];
    found.push(sparql(`Why links called “${link}” were calculated`, `${RDFS}
${RDF}
${PROV}

SELECT ?from ?to ?rule ?source {
  ?link rdfs:label ${JSON.stringify(link)} .
  ?fact rdf:subject/rdfs:label ?from ; rdf:predicate ?link ; rdf:object/rdfs:label ?to ;
    prov:wasGeneratedBy ?proof .
  ?proof prov:qualifiedAssociation/prov:hadPlan/rdfs:label ?rule ; prov:used ?source .
}
ORDER BY ?from ?to
LIMIT 20`), graphql(`Why links called “${link}” were calculated`, `{
  ${names.list(type)}(first: 3, where: { ${field(type, relationship)}: {} }) {
    records {
      id
      label
      ${field(type, relationship)}(first: 2, kind: Calculated) {
        links {
          record { id label }
          facts { why { rule meaning premises { text source } } }
        }
      }
    }
  }
}`));
  }
  return found.sort((a, b) => a.language === b.language ? 0 : a.language === "sparql" ? -1 : 1);

  function field(type: number, relationship: number): string {
    const fields = Object.values((schema.getType(names.type(type)) as GraphQLObjectType).getFields());
    return fields.find(({ extensions }) => extensions.relationship === relationship && extensions.way === "out")!.name;
  }
}

/** The kind of link that is most common in one class, among those that were recorded or among those that were calculated. */
function busiest({ at, graphs }: Scope, role: "records" | "conclusions"): { type: number; relationship: number } | undefined {
  const counts = new Map<string, number>();
  let best: string | undefined;
  at.subject.forEach((subject, fact) => {
    const type = at.type[subject], relationship = at.predicate[fact];
    if (graphs[at.source[fact]].role !== role || at.category[subject] !== ENTITY || type < 0 || at.ids[relationship] === TYPE) return;
    const key = `${type} ${relationship}`, count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (best === undefined || count > counts.get(best)!) best = key;
  });
  if (best === undefined) return undefined;
  const [type, relationship] = best.split(" ").map(Number);
  return { type, relationship };
}
