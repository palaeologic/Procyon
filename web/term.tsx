import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from "react";
import { UNCOUNTED, type ClassTerm, type Fact, type Item, type RelationshipTerm } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { ItemLink, Notes, Section, Statement } from "./details";
import { endsOf, readOntology, UNUSED, type Ontology } from "./ontology";
import { Button, Icon, ListState, Mark, Source, type IconName } from "./parts";
import { ProposeButton } from "./propose";
import { number, plural } from "./words";
import { isItem, nameOf } from "./workspace";

/** What the page around the details knows already, and what it can do. In Explore there is nothing of that. */
export const TermsContext = createContext<{ ontology?: Ontology; browse?: (type: string) => void }>({});

const TITLES = { entity: "Record", class: "Class", relationship: "Link", rule: "Rule" };
/** The groups for what an ontology is made of: what a class or a link says itself, and what others say about it. */
const GROUPS: Record<string, [string, string]> = { rdfs_subClassOf: ["Kind of", "Kinds of it"], rdfs_subPropertyOf: ["Kind of", "Kinds of it"], rdfs_domain: ["From", "Links from it"], rdfs_range: ["To", "Links to it"] };
const CONCLUDES = "procyon_concludes";
/** What attributes hold, in words for people who don't know the names of data types. */
const VALUES: Record<string, string> = {
  string: "Text", boolean: "Yes or no", integer: "Whole numbers", int: "Whole numbers", long: "Whole numbers", nonNegativeInteger: "Whole numbers", decimal: "Numbers", double: "Numbers", float: "Numbers",
  date: "Dates", dateTime: "Dates with a time", gYear: "Years", anyURI: "Web addresses", numbers: "Numbers", dates: "Dates", text: "Text",
};
/** These say the same in both directions. */
const MUTUAL = new Set(["owl_inverseOf", "owl_disjointWith", "owl_propertyDisjointWith", "owl_equivalentClass", "owl_equivalentProperty"]);

/** What a class, a link, an attribute or a rule means, and how it fits in with the others. */
export function Definition({ item }: { item: Item }) {
  const { graphs, can, types, origins, lookOf } = useData();
  const { ontology: given, browse } = useContext(TermsContext);
  const whole = useAnswer("schema", given ? undefined : {}), schema = whole.last?.data;
  const ontology = useMemo(() => given ?? (schema && readOntology(schema, origins)), [given, schema, origins]);
  const answer = useAnswer("definitions", { id: item.id, limit: 100 });
  const known = answer.last?.data?.item ?? item, facts = answer.all.flatMap(page => page.data?.facts ?? []);
  const shares = origins.flatMap(({ name, classes }) => classes.filter(one => one.item.id === item.id).map(({ count }) => `${number(count)} from ${name}`));
  const records = types.find(type => type.item.id === item.id)?.count ?? 0;
  const term = ontology?.classes.get(item.id), link = ontology?.links.get(item.id), source = ontology && ontology.sections.length > 1 && ontology.home.get(item.id)?.title;
  return <div className="term-details">
    <header className="record-head"><Mark look={known.category === "class" ? lookOf({ ...item, category: "entity", type: item.id }) : { ...lookOf(item), ...link?.literal ? { icon: "table" } : {} }} size={42}/>
      <div><h2>{known.label}</h2><p>{link?.literal ? "Attribute" : TITLES[known.category]}{source && ` · ${source}`}</p></div></header>
    {known.description && <p>{known.description}</p>}
    <Notes notes={answer.last?.data?.notes ?? []}/>
    {(term || !ontology && known.category === "class") && (!records ? <p className="hint">There are no records of this class that you can see.</p>
      : browse ? <Button icon="search" label={records === UNCOUNTED ? "Browse its records" : `Browse ${plural(records, "record")}`} kind="main" onClick={() => browse(item.id)}/> : <p className="hint">{plural(records, "record")} you can see.</p>)}
    {shares.length > 1 && <p className="hint">{shares.join(", ")}</p>}
    {ontology && term && <ClassGroups ontology={ontology} term={term}/>}
    {ontology && link && <LinkGroups ontology={ontology} link={link} facts={facts}/>}
    {!ontology && whole.last && <Pieces item={known} facts={facts}/>}
    <Others item={known} facts={facts.filter(({ predicate }) => !(predicate.id in GROUPS))} ontology={ontology}/>
    <ListState pages={answer} what="this definition"/>
    <p className="said-by"><Source graphs={graphs} id={known.graph} kind="Original"/></p>
    {can("propose") && known.category !== "rule" && <ProposeButton item={known} facts={facts}/>}
  </div>;
}

/** Where a class is, when these details are about something from another source. Both may have a class of the same name. */
function elsewhere({ home }: Ontology, id: string, about: string): string | undefined {
  const place = home.get(id);
  return place?.title && place.title !== UNUSED && home.has(about) && place !== home.get(about) ? `in ${place.title}` : undefined;
}

function ClassGroups({ ontology, term: { item: { id }, broader } }: { ontology: Ontology; term: ClassTerm }) {
  const links = [...ontology.links.values()].map(link => ({ link, ...endsOf(ontology, link) }));
  const out = links.filter(({ link, from }) => !link.literal && from.includes(id)), into = links.filter(({ link, to }) => !link.literal && to.includes(id)), attributes = links.filter(({ link, from }) => link.literal && from.includes(id));
  // What holds for a broader class holds for this one too.
  const above = new Set(broader);
  for (const one of above) for (const other of ontology.classes.get(one)?.broader ?? []) if (other !== id) above.add(other);
  const inherited = [...above].flatMap(one => { const item = ontology.classes.get(one)?.item, own = links.filter(({ from }) => from.includes(one)); return item && own.length ? [{ item, own }] : []; });
  return <>
    <Rows title="Kind of" rows={classRows(ontology, broader, id)}/>
    <Rows title="Kinds of it" rows={classRows(ontology, ontology.narrower.get(id)!.map(({ item }) => item.id), id)}/>
    <Rows title="Links from it" rows={out.map(({ link, to }) => <LinkLine key={link.item.id} icon="out" link={link} to={<Ends ontology={ontology} ids={to} about={id}/>}/>)}/>
    <Rows title="Links to it" rows={into.map(({ link, from }) => <LinkLine key={link.item.id} icon="back" link={link} to={<><em>from</em><Ends ontology={ontology} ids={from} about={id}/></>}/>)}/>
    <Rows title="Attributes" rows={attributes.map(({ link }) => <LinkLine key={link.item.id} icon="table" link={link} to={<em>{link.holds ?? "text"}</em>}/>)}/>
    {inherited.map(({ item, own }) => <Section key={item.id} title={`Also, as a kind of ${item.label}`}><p className="names">{own.map(({ link }) => <ItemLink key={link.item.id} item={link.item}/>)}</p></Section>)}
  </>;
}

function LinkGroups({ ontology, link, facts }: { ontology: Ontology; link: RelationshipTerm; facts: Fact[] }) {
  const { item, literal, links, holds, broader } = link, { from, to } = endsOf(ontology, link);
  const datatype = facts.find(({ subject, predicate, object }) => subject.id === item.id && predicate.id === "rdfs_range" && !isItem(object)), value = datatype ? nameOf(datatype.object) : holds ?? "text", kinds = [...ontology.links.values()].filter(({ broader }) => broader.includes(item.id));
  const isInherited = !link.from.length && from.length > 0 || !link.to.length && to.length > 0;
  return <>
    {!literal && <p className="hint">{links ? `${plural(links, "link")} you can see.` : "There are no links of this kind that you can see."}</p>}
    <Rows title={literal ? "Of" : "From"} rows={from.length ? classRows(ontology, from, item.id) : [<li key="any">Any record</li>]}/>
    <Rows title={literal ? "Holds" : "To"} rows={literal ? [<li key="value">{VALUES[value] ?? value}</li>] : to.length ? classRows(ontology, to, item.id) : [<li key="any">Any record</li>]}/>
    {isInherited && <p className="hint">This follows from the broader link.</p>}
    <Rows title="Kind of" rows={broader.flatMap(id => { const above = ontology.links.get(id); return above ? [<LinkLine key={id} icon="up" link={above}/>] : []; })}/>
    <Rows title="Kinds of it" rows={kinds.map(kind => <LinkLine key={kind.item.id} icon="down" link={kind}/>)}/>
  </>;
}

/** The largest ontologies are never here as a whole, so the groups are made of what is said about this one alone. */
function Pieces({ item, facts }: { item: Item; facts: Fact[] }) {
  const { types } = useData(), groups = new Map<string, ReactNode[]>(["Kind of", "Kinds of it", "From", "To", "Links from it", "Links to it"].map(title => [title, []]));
  for (const { id, subject, predicate, object } of facts) {
    const isOwn = subject.id === item.id, end = isOwn ? object : subject;
    groups.get(GROUPS[predicate.id]?.[isOwn ? 0 : 1])?.push(!isItem(end) ? <li key={id}>{VALUES[end.value] ?? end.value}</li>
      : end.category === "class" ? <ClassLine key={id} term={{ item: end, records: types.find(({ item }) => item.id === end.id)?.count ?? 0 }}/> : <LinkLine key={id} icon="out" link={{ item: end, links: 0 }}/>);
  }
  return [...groups].map(([title, rows]) => <Rows key={title} title={title} rows={rows}/>);
}

/** Whatever else the ontology says about it, and the rules that add it. */
function Others({ item, facts, ontology }: { item: Item; facts: Fact[]; ontology?: Ontology }) {
  const rules = facts.filter(({ predicate, object }) => predicate.id === CONCLUDES && isItem(object) && object.id === item.id);
  const others = facts.filter(fact => !rules.includes(fact)).map(fact => {
    const { subject, predicate, object } = fact, isOwn = subject.id === item.id, end = isOwn ? object : subject, place = ontology && isItem(end) && elsewhere(ontology, end.id, item.id);
    if (item.category === "rule" && isItem(end)) return <li key={fact.id}><Icon name={end.category === "class" ? "class" : "out"} size={16}/><ItemLink item={end}/></li>;
    // What kind of link it is says enough without the word "type".
    if (isOwn && predicate.id === "rdf_type" && isItem(end)) return <li key={fact.id}><span><ItemLink item={end}/><small>{end.description}</small></span></li>;
    if (!isOwn && !MUTUAL.has(predicate.id)) return <li key={fact.id}><Statement fact={fact}/></li>;
    return <li key={fact.id}><span><ItemLink item={predicate}/> <Icon name="out" size={14}/> {isItem(end) ? <ItemLink item={end}/> : end.value}{place && <small>{place}</small>}</span></li>;
  });
  return <>
    <Rows title={item.category === "rule" ? "What it adds" : "What else is said about it"} rows={others}/>
    <Rows title="Rules that add it" rows={rules.map(({ id, subject }) => <li key={id}><Icon name="rule" size={16}/><ItemLink item={subject}/></li>)}/>
  </>;
}

/** A short group. A long one shows its beginning, and the rest on a click. */
function Rows({ title, rows }: { title: string; rows: ReactNode[] }) {
  const [all, setAll] = useState(false), most = 8;
  if (!rows.length) return null;
  return <Section title={title}><ul className="term-rows">{all || rows.length <= most + 1 ? rows : rows.slice(0, most)}</ul>
    {!all && rows.length > most + 1 && <Button label={`Show all ${number(rows.length)}`} kind="text" onClick={() => setAll(true)}/>}</Section>;
}

function classRows(ontology: Ontology, ids: string[], about: string) {
  return ids.flatMap(id => { const term = ontology.classes.get(id); return term ? [<ClassLine key={id} term={term} place={elsewhere(ontology, id, about)}/>] : []; });
}
function ClassLine({ term: { item, records }, place }: { term: Pick<ClassTerm, "item" | "records">; place?: string }) {
  const { lookOf } = useData();
  return <li><Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={22}/><span><ItemLink item={item}/>{place && <small>{place}</small>}</span>{records > 0 && <b>{number(records)}</b>}</li>;
}
function LinkLine({ icon, link: { item, links }, to }: { icon: IconName; link: Pick<RelationshipTerm, "item" | "links">; to?: ReactNode }) {
  return <li><Icon name={icon} size={16}/><span className="tie"><ItemLink item={item}/>{to}</span>{links > 0 && <b>{number(links)}</b>}</li>;
}
function Ends({ ontology, ids, about }: { ontology: Ontology; ids: string[]; about: string }) {
  const { lookOf } = useData(), items = ids.flatMap(id => ontology.classes.get(id)?.item ?? []);
  if (!items.length) return <em>any record</em>;
  return items.map((item, i) => {
    const place = elsewhere(ontology, item.id, about);
    return <Fragment key={item.id}>{i > 0 && <em>or</em>}<span className="end"><Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={18}/><ItemLink item={item}/></span>{place && <em>{place}</em>}</Fragment>;
  });
}
