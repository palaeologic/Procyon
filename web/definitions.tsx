import cytoscape, { type Core } from "cytoscape";
import { useEffect, useMemo, useRef } from "react";
import type { Item, Outputs } from "../contract/explorer";
import { breakable, fitGraph, iconImage, sheet } from "./canvas";
import { useAnswer, useData } from "./data";
import { useExplorer } from "./explorer";
import { arrange, type Pair } from "./layout";
import { Button, Icon, ItemRow, ListState, Mark } from "./parts";
import { number, plural, shorten } from "./words";

type Schema = Outputs["schema"];

/** What the words in the data mean. For reading only: nothing on this page can change anything. */
export function Definitions({ dark, browse }: { dark: boolean; browse: (type: string) => void }) {
  const { lookOf } = useData();
  const { show, selection } = useExplorer();
  const answer = useAnswer("schema", {});
  const schema = answer.last?.data;
  const pick = (item: Item) => show({ kind: "item", item });
  const current = selection?.kind === "item" ? selection.item.id : undefined;
  if (!schema) return <main className="page" id="main"><h1>Definitions</h1><ListState pages={answer} what="definitions"/></main>;
  if (!schema.classes.length) return <main className="page" id="main"><h1>Definitions</h1><p>There are no definitions you can see.</p></main>;
  const name = (id: string) => schema.classes.find(({ item }) => item.id === id)?.item.label ?? schema.relationships.find(({ item }) => item.id === id)?.item.label ?? "";
  const ends = (ids: string[]) => ids.map(name).join(" or ") || "anything";
  return <main className="page definitions" id="main">
    <h1>Definitions</h1>
    <p className="lead">What the classes and links in this data mean, and which rules calculate new facts.</p>
    <SchemaMap schema={schema} dark={dark} current={current} pick={pick}/>
    <section aria-label="Classes"><h2>Classes</h2><table><thead><tr><th scope="col">Class</th><th scope="col">Kind of</th><th scope="col">Records you can see</th></tr></thead>
      <tbody>{schema.classes.map(({ item, broader, records }) => <tr key={item.id} aria-current={current === item.id || undefined}>
        <td><span className="named"><Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={24}/><button type="button" className="cell" onClick={() => pick(item)}>{item.label}</button></span></td>
        <td>{broader.map(name).join(", ")}</td><td>{records ? <Button kind="text" label={number(records)} title={`Browse ${plural(records, "record")}`} onClick={() => browse(item.id)}/> : "None"}</td></tr>)}</tbody></table></section>
    <section aria-label="Links and attributes"><h2>Links and attributes</h2><table><thead><tr><th scope="col">Name</th><th scope="col">From</th><th scope="col">To</th><th scope="col">Kind of</th><th scope="col">Links you can see</th></tr></thead>
      <tbody>{schema.relationships.map(({ item, from, to, broader, links, literal }) => <tr key={item.id} aria-current={current === item.id || undefined}>
        <td><button type="button" className="cell" onClick={() => pick(item)}>{item.label}</button></td><td>{ends(from)}</td><td>{literal ? "a value" : ends(to)}</td>
        <td>{broader.map(name).join(", ")}</td><td>{literal ? "" : links ? number(links) : "None"}</td></tr>)}</tbody></table></section>
    <Rules current={current} pick={pick}/>
  </main>;
}

function Rules({ current, pick }: { current?: string; pick: (item: Item) => void }) {
  const { lookOf } = useData();
  const found = useAnswer("search", { text: "", category: "rule", limit: 50 });
  const rules = found.all.flatMap(page => page.data?.items ?? []);
  if (found.last?.complete && !rules.length) return null;
  return <section aria-label="Rules"><h2>Rules</h2><p className="hint">Rules are applied when data is released. Every fact they add is marked Calculated and explains itself.</p>
    <div className="cards">{rules.map(rule => <ItemRow key={rule.id} item={{ ...rule, typeLabel: rule.description ?? rule.typeLabel }} lookOf={lookOf} current={current === rule.id} onClick={() => pick(rule)}/>)}</div>
    <ListState pages={found} what="rules"/></section>;
}

/** More than this many classes, each with its links, is a picture nobody can read. */
const DRAWN = 40;

/** Classes and the links between them. The tables below hold the same, so this is hidden from screen readers. */
function SchemaMap({ schema: whole, dark, current, pick }: { schema: Schema; dark: boolean; current?: string; pick: (item: Item) => void }) {
  const { lookOf } = useData();
  const schema = useMemo(() => ({ ...whole, classes: [...whole.classes].sort((a, b) => b.records - a.records).slice(0, DRAWN) }), [whole]);
  const box = useRef<HTMLDivElement>(null);
  const graph = useRef<Core | undefined>(undefined);
  const latest = useRef(pick);
  latest.current = pick;
  const edges = useMemo(() => {
    const known = new Set(schema.classes.map(({ item }) => item.id));
    return [
      ...schema.classes.flatMap(({ item, broader }) => broader.map(to => ({ id: `${item.id} ${to}`, item: undefined, from: item.id, to, label: "Kind of", broader: true }))),
      ...schema.relationships.flatMap(({ item, from, to }) => from.flatMap(a => to.map(b => ({ id: `${item.id} ${a} ${b}`, item, from: a, to: b, label: item.label, broader: false })))),
    ].filter(({ from, to }) => known.has(from) && known.has(to));
  }, [schema]);

  useEffect(() => {
    const cy = graph.current = cytoscape({ container: box.current, elements: [], layout: { name: "preset" }, minZoom: 0.2, maxZoom: 2, userZoomingEnabled: false, boxSelectionEnabled: false, autounselectify: true });
    const watch = new ResizeObserver(() => { cy.resize(); fitGraph(cy, false); });
    watch.observe(box.current!);
    return () => { watch.disconnect(); cy.destroy(); };
  }, []);
  useEffect(() => {
    const cy = graph.current!;
    const ids = schema.classes.map(({ item }) => item.id);
    const pairs = edges.map(({ from, to }): Pair => [from, to]);
    const busiest = [...ids].sort((a, b) => pairs.filter(pair => pair.includes(b)).length - pairs.filter(pair => pair.includes(a)).length)[0];
    // More room than between records, because here every link shows its name.
    const positions = new Map([...arrange("radial", busiest, ids, pairs)].map(([id, { x, y }]) => [id, { x: x * 1.6, y: y * 1.12 }]));
    cy.style([...sheet(dark), { selector: "edge", style: {
      "label": "data(label)", "font-size": 10.5, "color": dark ? "#c9d8de" : "#36505c", "font-family": "system-ui, sans-serif", "text-wrap": "wrap", "text-max-width": "110px",
      "text-background-color": dark ? "#10222b" : "#ffffff", "text-background-opacity": 0.92, "text-background-padding": "3px", "control-point-step-size": 62, "loop-direction": "-45deg", "loop-sweep": "50deg",
    } }, { selector: "edge.broader", style: { "line-style": "dotted", "label": "" } }]);
    cy.batch(() => {
      cy.elements().remove();
      cy.add([
        ...schema.classes.map(({ item }) => {
          const look = lookOf({ ...item, category: "entity", type: item.id });
          const [ink, fill] = dark ? [look.darkInk, look.darkFill] : [look.ink, look.fill];
          return { group: "nodes" as const, position: { ...positions.get(item.id)! }, data: { id: "n:" + item.id, label: breakable(shorten(item.label, 32)), size: 11.5, ink, fill, shape: look.shape, icon: iconImage(look.icon, ink) } };
        }),
        ...edges.map(({ id, from, to, label, broader }) => ({ group: "edges" as const, classes: broader ? "broader" : "", data: { id: "f:" + id, source: "n:" + from, target: "n:" + to, label: shorten(label, 40), color: dark ? "#8ea9b4" : "#6b8894" } })),
      ]);
    });
    cy.removeListener("tap");
    cy.on("tap", "node", event => { const found = schema.classes.find(({ item }) => "n:" + item.id === event.target.id()); if (found) latest.current(found.item); });
    cy.on("tap", "edge", event => { const found = edges.find(({ id }) => "f:" + id === event.target.id()); if (found?.item) latest.current(found.item); });
    fitGraph(cy, false);
  }, [schema, edges, lookOf, dark]);
  useEffect(() => {
    const cy = graph.current!;
    cy.elements(".selected").removeClass("selected");
    if (current) cy.elements().filter(element => element.id() === "n:" + current || element.id().startsWith(`f:${current} `)).addClass("selected");
  }, [current, schema, dark]);
  return <figure className="schema-map"><div ref={box} className="schema-drawing" aria-hidden="true"/><figcaption><Icon name="info" size={14}/> Select a class or link to read about it. Dotted lines mean “kind of”.
    {whole.classes.length > DRAWN && ` These are the ${DRAWN} classes with the most records. The table has all ${number(whole.classes.length)}.`}</figcaption></figure>;
}
