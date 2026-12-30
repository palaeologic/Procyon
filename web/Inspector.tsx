import { useEffect, useRef } from "react";
import type { Fact, Filters, Graph, Group, Item } from "../contract";
import { keyFor, label, planFor, sentence, type Workspace } from "./model";
import { Badge, Control, Icon, source } from "./ui";
import { usePages, type Pages } from "./usePages";
import { Pager } from "./Discover";

export type Selection =
  | { tag: "node"; node: Item }
  | { tag: "edge"; edge: Fact }
  | { tag: "term"; term: Item }
  | { tag: "why"; edge: Fact };

type Props = {
  work?: Workspace;
  selection?: Selection;
  filters: Filters;
  graphs: Graph[];
  snapshot?: string;
  relations: Pages<"relationshipCounts">;
  groups: Group[];
  busy: boolean;
  inspect: (selection: Selection) => void;
  expand: (group: Group) => void;
  reveal: (id: string, facts: Fact[], target: Fact) => void;
  open: (item: Item) => void;
};

function Evidence({ fact, view, statement = false }: { fact: Fact; view: Props; statement?: boolean }) {
  const { inspect, graphs, open } = view;
  const { subject, object, predicate } = fact;
  return <article className="pc-evidence">
    {statement && <button className="pc-text" onClick={() => open(subject)}>{subject.label}</button>}
    <button className="pc-link" onClick={() => inspect({ tag: "term", term: predicate })}>
      {predicate.label}<Icon name="book" size={14}/>
    </button>
    {typeof object === "string" ? <strong>{object}</strong> :
      <button className="pc-text" onClick={() => open(object)}>{object.label}</button>}
    <div><Badge kind={fact.kind}/> <small>{source(graphs, fact.graph)}</small></div>
    {fact.kind === "Calculated" && <button className="pc-primary" onClick={() => inspect({ tag: "why", edge: fact })}>
      <Icon name="info"/> Why?
    </button>}
  </article>;
}

function Explanation({ view, edge }: { view: Props; edge: Fact }) {
  const query = usePages("explain", { id: edge.id }, view.snapshot);
  const proof = query.last?.data?.proof;
  return <>
    <h2>Why?</h2>
    <p>{sentence(edge)}</p>
    <Badge kind={edge.kind}/> <small>{source(view.graphs, edge.graph)}</small>
    {proof && <>
      <section>
        <h3>Rule</h3>
        <button className="pc-link" onClick={() => view.inspect({ tag: "term", term: proof.rule })}>
          <Icon name="book"/>{proof.rule.label}
        </button>
        {proof.rule.description && <p>{proof.rule.description}</p>}
      </section>
      <section>
        <h3>Supporting facts</h3>
        {proof.premises.map((premise, i) => <div key={premise.id + i}>
          <Evidence fact={premise} view={view} statement/>
          <button className="pc-show" disabled={!view.work}
            onClick={() => view.reveal(edge.id, proof.premises, premise)}>
            <Icon name="graph" size={15}/> Show on graph
          </button>
        </div>)}
      </section>
      <section>
        <h3>Versions</h3>
        <dl>{(["release", "mapping", "ontology", "reasoner"] as const).map(name =>
          <div key={name}><dt>{name}</dt><dd>{proof[name]}</dd></div>)}</dl>
        <details><summary>Proof fingerprint</summary><code>{proof.fingerprint}</code></details>
      </section>
    </>}
    <Pager series={query} noun="the explanation"/>
  </>;
}

function Definition({ view, term }: { view: Props; term: Item }) {
  const query = usePages("definitions", { id: term.id }, view.snapshot);
  const item = query.last?.data?.item;
  return <>
    <span className="pc-suptitle">Definition · {item?.category ?? term.category}</span>
    <h2>{item?.label ?? term.label}</h2>
    {item && <>
      <Badge kind={item.kind}/> <small>{source(view.graphs, item.graph)}</small>
      {item.description && <p>{item.description}</p>}
      <section>
        <h3>Related definitions</h3>
        {query.pages.flatMap(p => p.data?.facts ?? []).map(fact =>
          <Evidence view={view} fact={fact} key={fact.id} statement/>)}
        {query.last?.total === 0 && <p>No related definitions.</p>}
      </section>
    </>}
    <Pager series={query} noun="definitions" />
  </>;
}

function NodeDetails({ view, node }: { view: Props; node: Item }) {
  const { graphs, work, inspect, groups, relations, filters, busy, expand } = view;
  const info = usePages("describe", { id: node.id }, view.snapshot);
  const attributes = info.pages.flatMap(p => p.data?.attributes ?? []);
  const review = info.pages.flatMap(p => p.data?.review ?? []);
  const related = work?.edges.filter(f => f.subject.id === node.id ||
    (typeof f.object !== "string" && f.object.id === node.id)) ?? [];
  const calculated = related.find(f => f.kind === "Calculated");
  return <>
    <div className="pc-record">
      <span className="pc-suptitle">{node.category}</span>
      <h2>{node.label}</h2>
      <button className="pc-link" onClick={() => inspect({ tag: "term", term:
        node.category !== "entity" ? node : { ...node, id: node.type, category: "class", label: node.typeLabel } })}>
        <Icon name="book" size={15} />{node.category === "entity" ? node.typeLabel : "Definition"}
      </button>
      <div><Badge kind={node.kind}/> <small>{source(graphs, node.graph)}</small></div>
      {node.description && <p>{node.description}</p>}
    </div>
    <section>
      <h3>Connections</h3>
      <p className="pc-hint">{filters.type || filters.origin ? "Filtered neighbours. " : ""}
        Select a relationship to add up to 25 neighbours.</p>
      {groups.map(group => {
        const key = keyFor(planFor(node.id, group, filters));
        const progress = work?.pages.get(key);
        const done = !!progress && !progress.next;
        return <div key={key} className="pc-group">
          <button onClick={() => expand(group)} disabled={busy || done}>
            <Icon name={group.direction === "in" ? "back" : "next"} size={15} />
            <span>{group.predicate.label}
              <small>{group.direction === "in" ? "Incoming" : "Outgoing"}
                {progress && ` · ${progress.shown} of ${group.count} shown`}
                {progress?.next && " · Show more"}
              </small>
            </span>
            <b>{group.count}</b><Icon name={done ? "tick" : "add"} size={14}/>
          </button>
          <Control icon="book" text={"Definition of " + group.predicate.label}
            action={() => inspect({ tag: "term", term: group.predicate })}/>
        </div>;
      })}
      <Pager series={relations} noun="connections"/>
      {!groups.length && relations.last?.complete && <p>No matching connections.</p>}
    </section>
    {calculated && <section>
      <h3>Calculated evidence</h3>
      <p>{sentence(calculated)}</p>
      <button className="pc-link" onClick={() => inspect({ tag: "why", edge: calculated })}>
        <Icon name="info" size={15}/>Why?
      </button>
    </section>}
    {!!review.length && <section>
      <h3>Review context</h3>
      {review.map(fact => <Evidence key={fact.id} fact={fact} view={view}/>)}
    </section>}
    {!!attributes.length && <section>
      <h3>Attributes</h3>
      {attributes.map(fact => <Evidence key={fact.id} fact={fact} view={view}/>)}
    </section>}
    <Pager series={info} noun="record details"/>
  </>;
}

export function Inspector(view: Props) {
  const { selection, inspect, work } = view;
  const prior = useRef<Selection[]>([]);
  const scroll = useRef<HTMLElement>(null);
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [selection]);
  useEffect(() => { if (selection?.tag === "node") prior.current = []; }, [work?.seed, selection]);
  function follow(next: Selection) {
    if (selection) prior.current = [...prior.current.slice(-9), selection];
    inspect(next);
  }
  const linkView = { ...view, inspect: follow };
  return <aside ref={scroll} className="pc-inspect" aria-label="Details">
    <div className="pc-row">
      {work && selection?.tag !== "node"
        ? <button className="pc-link" onClick={() => inspect(prior.current.pop() ?? { tag: "node", node: work.seed })}>
          <Icon name="back" size={16}/>Back
        </button>
        : <div className="pc-suptitle">Details</div>}
      {work && selection?.tag === "node" && work.seed.id !== selection.node.id &&
        <button className="pc-link" onClick={() => inspect({ tag: "node", node: work.seed })}>Starting point</button>}
    </div>
    {!selection && <p>Select a node, link or definition to inspect its evidence.</p>}
    {selection?.tag === "node" && <NodeDetails view={linkView} node={selection.node}/>}
    {selection?.tag === "edge" && <>
      <h2>Relationship</h2>
      <Evidence fact={selection.edge} view={linkView} statement/>
      <p>{selection.edge.predicate.description}</p>
      <small>From {selection.edge.subject.label} to {label(selection.edge.object)}</small>
    </>}
    {selection?.tag === "why" && <Explanation view={linkView} edge={selection.edge}/>}
    {selection?.tag === "term" && <Definition view={linkView} term={selection.term}/>}
  </aside>;
}
