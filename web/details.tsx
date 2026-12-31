import { useEffect, useRef, useState, type ReactNode } from "react";
import { LIMITS, type Fact, type Filters, type Graph, type Group, type Item, type Note } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { useExplorer, type Selection } from "./explorer";
import { Button, Copy, Icon, KindTag, ListState, Mark, Source, type IconName } from "./parts";
import { from, moment, NOTES, number, plural } from "./words";
import { ProposeButton } from "./propose";
import { contents, isItem, nameOf, opened, planFor, stopsOf, type Path, type Plan } from "./workspace";

/** Beside the definitions, a record that was selected on the graph would be out of place. */
export const isTerm = (selection?: Selection) => selection?.kind === "item" && selection.item.category !== "entity";

/** The right-hand panel: whatever is selected, where it comes from, and why it is there. Without a selection there is none. */
export function Details({ terms = false }: { terms?: boolean }) {
  const { selection: chosen, canGoBack, back, work, show, close } = useExplorer();
  const selection = terms && !isTerm(chosen) ? undefined : chosen;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.scrollTo(0, 0); }, [selection]);
  const path = !terms && selection && selection.kind !== "path" ? work?.path : undefined;
  if (!selection) return null;
  return <aside className="details" aria-label="Details" ref={panel}>
    <div className="details-top">
      {canGoBack ? <Button icon="back" label="Back" kind="text" onClick={back}/>
        : path && <Button icon="path" label="Back to the path" kind="text" onClick={() => show({ kind: "path", path })}/>}
      <span className="spacer"/><Button icon="close" label="Close details" hideLabel kind="quiet" onClick={close}/>
    </div>
    <Selected key={identity(selection)} selection={selection}/>
  </aside>;
}
const identity = (selection: Selection) => selection.kind + ":" + (selection.kind === "item" ? selection.item.id
  : selection.kind === "path" ? `${selection.path.input.from} ${selection.path.input.to}` : selection.fact.id);

function Selected({ selection }: { selection: Selection }) {
  if (selection.kind === "why") return <Why fact={selection.fact}/>;
  if (selection.kind === "fact") return <LinkDetails fact={selection.fact}/>;
  if (selection.kind === "path") return <PathDetails path={selection.path}/>;
  return selection.item.category === "entity" ? <RecordDetails item={selection.item}/> : <Definition item={selection.item}/>;
}

function Section({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return <section><h3>{title}{note}</h3>{children}</section>;
}

/** A name that opens what it names. */
function ItemLink({ item }: { item: Item }) {
  const { follow } = useExplorer();
  return <button type="button" className="link" onClick={() => follow({ kind: "item", item })}>{item.label}</button>;
}

/** One statement in words, with each part a link. */
export function Statement({ fact, plain = false }: { fact: Fact; plain?: boolean }) {
  const { subject, predicate, object } = fact;
  if (plain) return <span className="statement">{subject.label} → {predicate.label} → {nameOf(object)}</span>;
  return <span className="statement"><ItemLink item={subject}/> <Icon name="out" size={14}/> <ItemLink item={predicate}/> <Icon name="out" size={14}/> {isItem(object) ? <ItemLink item={object}/> : object.value}</span>;
}

const NOTE_ICONS: Record<Note["reason"], IconName> = { missing: "info", repeated: "info", uncertain: "warning", limit: "info", contradiction: "warning", other: "info" };

function Notes({ notes }: { notes: Note[] }) {
  const { graphs } = useData();
  return notes.map(({ reason, text, graph }) => <p key={graph + reason + text} className={`note ${reason}`}>
    <Icon name={NOTE_ICONS[reason]} size={16}/><span><b>{NOTES[reason]}.</b> {text} <small>{from(graphs, graph)}</small></span></p>);
}

/** A longer value than this gets lines of its own below its name. */
const SHORT = 34;
/** Values with their source. When all have the same one, it is said once. */
function Attributes({ facts }: { facts: Fact[] }) {
  const { graphs } = useData();
  const [first] = facts, same = facts.every(({ graph }) => graph === first.graph);
  return <Section title="Attributes">
    <dl className="attributes">{facts.map(fact => <div key={fact.id} className={nameOf(fact.object).length > SHORT ? "long" : undefined}><dt><ItemLink item={fact.predicate}/></dt>
      <dd>{nameOf(fact.object)}{!same && <Source graphs={graphs} id={fact.graph} kind={fact.kind}/>}</dd></div>)}</dl>
    {same && <p><Source graphs={graphs} id={first.graph} kind={first.kind}/></p>}
  </Section>;
}

function RecordDetails({ item }: { item: Item }) {
  const { graphs, lookOf, can } = useData();
  const { work, follow, hide, startFrom } = useExplorer();
  const about = useAnswer("describe", { id: item.id });
  const known = about.all[0]?.data?.item ?? item;
  const parts = about.all.flatMap(page => page.data ?? []);
  const types = parts.flatMap(part => part.types), notes = parts.flatMap(part => part.notes), attributes = parts.flatMap(part => part.attributes);
  const present = work && contents(work).items.some(({ id }) => id === item.id);
  return <>
    <header className="record-head">
      <Mark look={lookOf(known)} size={42}/>
      <div><h2>{known.label}</h2><p>{known.code && <span className="code">{known.code}</span>}{known.typeLabel}</p></div>
    </header>
    {known.description && <p>{known.description}</p>}
    <Notes notes={notes}/>
    <Connections item={known}/>
    {attributes.length > 0 && <Attributes facts={attributes}/>}
    {types.length > 0 && <Section title="Classes"><ul className="list">{types.map(fact => <li key={fact.id}>
      {isItem(fact.object) && <ItemLink item={fact.object}/>}<Source graphs={graphs} id={fact.graph} kind={fact.kind}/>
      {fact.kind === "Calculated" && <Button label="Why?" kind="text" onClick={() => follow({ kind: "why", fact })}/>}</li>)}</ul></Section>}
    <ListState pages={about} what="this record"/>
    {!types.length && <p className="source-line">Listed by {from(graphs, known.graph)}</p>}
    {can("history") && !graphs.some(graph => graph.live) && <Changes id={item.id}/>}
    {work && <div className="row">
      {work.seed.id !== item.id && <Button icon="explore" label="Start from here" onClick={() => startFrom(known)}/>}
      {present && work.seed.id !== item.id && <Button icon="hide" label="Take off the graph" onClick={() => hide(item.id)}/>}
    </div>}
  </>;
}

/** Recorded links first, then the ones that lead furthest. */
export const inOrder = (groups: Group[]) => [...groups].sort((a, b) =>
  Number(b.kinds.includes("Original")) - Number(a.kinds.includes("Original")) || b.count - a.count);

/** Relationships with their counts, before anything is loaded. Counts only ever cover what this reader may see. */
function Connections({ item }: { item: Item }) {
  const { types, graphs } = useData();
  const { filters, setFilters } = useExplorer();
  const [narrow, setNarrow] = useState(Object.values(filters).some(Boolean));
  const counts = useAnswer("relationshipCounts", { id: item.id, ...filters, limit: 100 });
  const groups = inOrder(counts.all.flatMap(page => page.data?.groups ?? []));
  const active = Object.values(filters).filter(Boolean).length;
  const set = (change: Partial<Filters>) => setFilters(old => Object.fromEntries(Object.entries({ ...old, ...change }).filter(([, value]) => value)));
  return <Section title="Links" note={<Button icon="filter" label={active ? `Filters: ${active}` : "Filter links"} hideLabel={!active} kind="quiet" pressed={narrow} onClick={() => setNarrow(!narrow)}/>}>
    {narrow && <div className="link-filters">
      <label>Linked to<select value={filters.type ?? ""} onChange={event => set({ type: event.target.value })}>
        <option value="">Any class</option>{types.map(({ item }) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label>Source<select value={filters.origin ?? ""} onChange={event => set({ origin: event.target.value })}>
        <option value="">Every source</option>{[...new Set(graphs.filter(graph => graph.role !== "ontology").map(graph => graph.origin))].map(name => <option key={name}>{name}</option>)}</select></label>
      <label>Kind<select value={filters.kind ?? ""} onChange={event => set({ kind: event.target.value as Filters["kind"] })}>
        <option value="">Original and calculated</option><option>Original</option><option>Calculated</option></select></label>
      {active > 0 && <Button label="Clear" onClick={() => setFilters({})}/>}
    </div>}
    <ul className="groups">{groups.map(group => <LinkGroup key={group.direction + group.predicate.id} item={item} group={group} filters={filters}/>)}</ul>
    {!groups.length && counts.last?.complete && <p className="hint">{active ? "No links match these filters." : "No links are recorded for this record."}</p>}
    <ListState pages={counts} what="links"/>
  </Section>;
}

/** Links that arrive here are called by where they start, such as "Target from Antibody". */
export const From = ({ group: { direction, type } }: { group: Group }) => direction === "in" ? <em> from{type && ` ${type.label}`}</em> : null;

function LinkGroup({ item, group, filters }: { item: Item; group: Group; filters: Filters }) {
  const { work, expand, collapse, busy, startFrom, follow } = useExplorer();
  const plan = planFor(item.id, group, filters);
  const open = work && opened(work, plan);
  const onGraph = work && contents(work).items.some(({ id }) => id === item.id);
  const left = open ? group.count - open.shown : group.count;
  const { predicate, direction, count, kinds } = group;
  return <li className={open ? "group open" : "group"}>
    <button type="button" className="group-main" disabled={!!busy || !!open && !open.next} onClick={() => onGraph ? void expand(plan) : startFrom(item)}
      title={onGraph ? undefined : "Put this record on the graph first"}>
      <Icon name={direction === "out" ? "out" : "back"} size={15}/>
      <span>{predicate.label}<From group={group}/>
        <small>{open ? `${number(open.shown)} of ${number(count)} shown${open.next ? `. Show ${plural(Math.min(left, LIMITS.page), "more", "more")}` : ""}` : kinds.join(" and ")}</small></span>
      <b>{number(count)}</b><Icon name={open && !open.next ? "tick" : "add"} size={16}/>
    </button>
    {open && <Button icon="close" label={`Take ${predicate.label} off the graph`} hideLabel kind="quiet" onClick={() => collapse(plan)}/>}
    <Button icon="book" label={`What ${predicate.label} means`} hideLabel kind="quiet" onClick={() => follow({ kind: "item", item: predicate })}/>
    {open?.next && left > LIMITS.page && <ShowMany plan={plan} left={left}/>}
  </li>;
}

/** The rest at once, or as much of it as one request can bring. */
export function ShowMany({ plan, left, kind = "text" }: { plan: Plan; left: number; kind?: "text" | "plain" }) {
  const { expand, busy } = useExplorer();
  const most = LIMITS.maxPage;
  return <Button label={left > most ? `Show ${number(most)} more` : `Show all ${number(left)}`} kind={kind} disabled={!!busy} onClick={() => void expand(plan, most)}/>;
}

function LinkDetails({ fact }: { fact: Fact }) {
  const { graphs } = useData();
  const { follow } = useExplorer();
  const graph = graphs.find(({ id }) => id === fact.graph);
  return <>
    <h2>Link</h2>
    <p className="big"><Statement fact={fact}/></p>
    <p><Source graphs={graphs} id={fact.graph} kind={fact.kind}/></p>
    {fact.kind === "Calculated"
      ? <Button icon="info" label="Why?" kind="main" onClick={() => follow({ kind: "why", fact })}/>
      : graph && <p className="hint">{graph.live ? "Read from the database just now. It has not been checked or released." : <>Read from its source on {moment(graph.sourceAt)}. Released on {moment(graph.releasedAt)}.</>}</p>}
    {fact.predicate.description && <Section title={fact.predicate.label}><p>{fact.predicate.description}</p></Section>}
  </>;
}

/** A path, one record after another. Each link keeps the direction it was recorded in. */
function PathDetails({ path }: { path: Path }) {
  const { graphs, lookOf } = useData();
  const { follow, pickPath } = useExplorer();
  const { choices, facts, more } = path, stops = stopsOf(path), at = choices.indexOf(facts);
  const turn = (by: number) => pickPath({ ...path, facts: choices[(at + by + choices.length) % choices.length] });
  return <>
    <h2>Path</h2>
    <p>{plural(path.facts.length, "link")} from <ItemLink item={stops[0].item}/> to <ItemLink item={stops.at(-1)!.item}/>. This is how the records are linked, not a new fact.{stops.some(stop => stop.onward === false) && " An arrow up marks a link that was recorded the other way round."}</p>
    {choices.length > 1 && <div className="choices" role="group" aria-label="Paths of the same length">
      <Button icon="left" label="Previous path" hideLabel kind="quiet" onClick={() => turn(-1)}/>
      <span role="status">Path {at + 1} of {more ? `the first ${choices.length}. There are more of this length.` : `${choices.length} of this length`}</span>
      <Button icon="right" label="Next path" hideLabel kind="quiet" onClick={() => turn(1)}/></div>}
    <ol className="trail">{stops.map(({ item, fact, onward }) => <li key={item.id}>
      <Mark look={lookOf(item)} size={26}/><div><ItemLink item={item}/>
        {fact && <p><Icon name={onward ? "down" : "up"} size={15}/><span><button type="button" className="link plain" onClick={() => follow({ kind: "fact", fact })}>{fact.predicate.label}</button>{!onward && <span className="unseen"> (the other way round)</span>} <Source graphs={graphs} id={fact.graph} kind={fact.kind}/></span>
          {fact.kind === "Calculated" && <Button label="Why?" kind="text" onClick={() => follow({ kind: "why", fact })}/>}</p>}</div></li>)}</ol>
  </>;
}

/** Reads like an argument: what was found, because of what, by which rule, from which versions. */
function Why({ fact }: { fact: Fact }) {
  const { graphs } = useData();
  const { showEvidence, follow, work } = useExplorer();
  const answer = useAnswer("explain", { id: fact.id });
  const proof = answer.last?.data?.proof;
  const used = proof ? [...new Set(proof.premises.map(premise => premise.graph))].flatMap(id => graphs.find(graph => graph.id === id) ?? []) : [];
  const result = graphs.find(({ id }) => id === fact.graph);
  const role = (premise: Fact): Graph["role"] | undefined => graphs.find(({ id }) => id === premise.graph)?.role;
  const goesOn = proof?.premises.some(({ kind }) => kind === "Calculated");
  return <>
    <h2>Why is this here?</h2>
    <p className="big"><Statement fact={fact}/></p>
    <p><KindTag kind={fact.kind}/> Nobody recorded this. {proof && (goesOn ? "It follows from the facts below. Each one that is calculated too has a “Why?” of its own."
      : proof.premises.length ? "It follows from the original facts below." : "The rule below says it directly.")}</p>
    {proof && <>
      {proof.premises.length > 0 && <Section title="Because"><ol className="premises">{proof.premises.map((premise, i) => <li key={i + premise.id}>
        <Statement fact={premise}/><Source graphs={graphs} id={premise.graph} kind={premise.kind}/>
        {premise.kind === "Calculated" && <Button icon="info" label="Why?" kind="text" onClick={() => follow({ kind: "why", fact: premise })}/>}
        {role(premise) === "ontology"
          ? <Button icon="book" label="Read the definition" kind="text" onClick={() => follow({ kind: "item", item: premise.subject })}/>
          : <Button icon="explore" label="Show on the graph" kind="text" disabled={!work} onClick={() => showEvidence(fact, proof, premise)}/>}
      </li>)}</ol></Section>}
      <Section title="By this rule"><p><ItemLink item={proof.rule}/></p>{proof.rule.description && <p>{proof.rule.description}</p>}</Section>
      <Section title="Calculated from"><dl className="versions">
        {used.map(graph => <div key={graph.id}><dt>{graph.origin}</dt><dd>version {graph.version}</dd></div>)}
        <div><dt>Mapping</dt><dd>version {proof.mapping}</dd></div><div><dt>Reasoner</dt><dd>version {proof.reasoner}</dd></div>
        {result && <div><dt>Released</dt><dd>{moment(result.releasedAt)}</dd></div>}
      </dl></Section>
      <details className="fingerprint"><summary>Fingerprint</summary><p>The same facts, rule and versions always give the same fingerprint, so two people can check that they see the same explanation.</p>
        <code>{proof.fingerprint}</code><Copy text={proof.fingerprint} label="Copy"/></details>
    </>}
    <ListState pages={answer} what="the explanation"/>
  </>;
}

const TITLES = { entity: "Record", class: "Class", relationship: "Relationship", rule: "Rule" };

export function Definition({ item }: { item: Item }) {
  const { graphs, can, types } = useData();
  const answer = useAnswer("definitions", { id: item.id, limit: 100 });
  const known = answer.last?.data?.item ?? item;
  const facts = answer.all.flatMap(page => page.data?.facts ?? []);
  const count = types.find(type => type.item.id === item.id)?.count ?? 0;
  return <>
    <p className="eyebrow">{TITLES[known.category]}</p>
    <h2>{known.label}</h2>
    {known.description && <p>{known.description}</p>}
    {known.category === "class" && <p className="hint">{plural(count, "record")} you can see.</p>}
    <Notes notes={answer.last?.data?.notes ?? []}/>
    <p><Source graphs={graphs} id={known.graph} kind="Original"/></p>
    {facts.length > 0 && <Section title="How it fits in"><ul className="list">{facts.map(fact => <li key={fact.id}><Statement fact={fact}/></li>)}</ul></Section>}
    <ListState pages={answer} what="this definition"/>
    {can("propose") && known.category !== "rule" && <ProposeButton item={known} facts={facts}/>}
  </>;
}

/** What changed for one record since the version before this one. Only asked for when someone wants to know. */
function Changes({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return <details className="changes" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><Icon name="history" size={16}/> What changed since the last version</summary>{open && <ChangeList id={id}/>}</details>;
}

export function ChangeList({ id }: { id?: string }) {
  const { graphs } = useData();
  const answer = useAnswer("changes", { id });
  const changes = answer.all.flatMap(page => page.data?.changes ?? []);
  // The version of conclusions is made from the others.
  const before = (answer.last?.data?.before ?? []).filter(graph => graph.role !== "conclusions");
  return <>
    {answer.last?.data && !before.length && <p className="hint">There is no earlier version to compare with.</p>}
    {before.length > 0 && <p className="hint">Compared with {before.map(graph => `${graph.origin} version ${graph.version}`).join(", ")}.{!changes.length && " No link, class or attribute changed."}</p>}
    <ul className="list">{changes.map(({ change, fact }) => <li key={change + fact.id} className={change.toLowerCase()}>
      <b>{change}</b> <Statement fact={fact} plain/> <KindTag kind={fact.kind}/> <small>{graphs.find(graph => graph.id === fact.graph)?.origin}</small></li>)}</ul>
    <ListState pages={answer} what="changes"/>
  </>;
}
