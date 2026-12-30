import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import cytoscape, { type Core, type StylesheetJson } from "cytoscape";
import type { Fact, Graph, Group, Item } from "../contract";
import type { Selection } from "./Inspector";
import {
  coordinates, fitLabel, label, palette, sentence, styles, typeOf, type Position, type Workspace,
} from "./model";
import { Badge, Control, Icon, paths, source } from "./ui";

type Common = {
  work: Workspace;
  selection?: Selection;
  inspect: (selection: Selection) => void;
};

type DrawingProps = Common & {
  dark: boolean;
  move: (id: string, point: Position) => void;
  groups: Group[];
  expand: (group: Group) => void;
  busy: boolean;
};

function key(selection?: Selection) {
  if (selection?.tag === "node") return "n-" + selection.node.id;
  if (selection?.tag === "edge" || selection?.tag === "why") return "e-" + selection.edge.id;
  return "";
}

function detail(choice: Selection) {
  if (choice.tag === "edge" || choice.tag === "why") return choice.edge.kind + " · " + sentence(choice.edge);
  return choice.tag === "node" ? choice.node.label : choice.term.label;
}

function sheet(dark: boolean): StylesheetJson {
  const edge = dark ? "#9aabb7" : "#899faa";
  const text = dark ? "#e1ecef" : "#253d49";
  const paper = dark ? "#17303a" : "#ffffff";
  return [
    { selector: "node", style: {
      "label": "data(name)", "shape": node => node.data("shape"), "width": 151, "height": 82,
      "background-color": "data(fill)", "border-color": "data(ink)", "border-width": 1.8,
      "color": "data(ink)", "font-size": 13, "font-weight": "bold", "font-family": "system-ui",
      "text-valign": "center", "text-halign": "center", "text-margin-y": 12,
      "text-wrap": "wrap", "text-overflow-wrap": "anywhere", "text-max-width": "105px",
      "background-image": "data(icon)", "background-height": 19, "background-width": 19,
      "background-position-y": "15%", "background-position-x": "50%",
      "overlay-padding": 5, "overlay-opacity": 0,
    } },
    { selector: "edge", style: {
      "width": 1.65, "line-color": edge, "target-arrow-shape": "triangle",
      "target-arrow-color": edge, "curve-style": "bezier", "arrow-scale": 0.9,
      "control-point-step-size": 75, "font-size": 12, "font-weight": "bold",
      "font-family": "system-ui", "color": text, "text-background-color": paper,
      "text-background-opacity": 1, "text-background-padding": "4px", "text-background-shape": "roundrectangle",
      "text-wrap": "wrap", "text-max-width": "128px", "overlay-opacity": 0,
    } },
    { selector: "edge.derived", style: {
      "line-style": "dashed", "label": "Calculated", "font-size": 11,
      "line-color": dark ? "#c4abff" : "#7164aa", "target-arrow-color": dark ? "#c4abff" : "#7164aa",
    } },
    { selector: "node.focused, node.highlight", style: {
      "border-width": 3.5, "overlay-color": "data(ink)", "overlay-opacity": 0.12, "overlay-padding": 9,
    } },
    { selector: "edge.focused, edge.highlight", style: {
      "label": "data(label)", "line-color": dark ? "#68e5d6" : "#056f65",
      "target-arrow-color": dark ? "#68e5d6" : "#056f65", "width": 3,
      "font-size": 13, "z-index": 99,
    } },
  ];
}

function redraw(cy: Core, work: Workspace, dark: boolean) {
  const colors = styles(work.nodes);
  const preset = coordinates(work);
  cy.batch(() => {
    cy.elements().remove();
    cy.style(sheet(dark));
    for (const node of work.nodes) {
      const [color, fill, shape, glyph] = colors.get(typeOf(node))!;
      const ink = dark ? fill : color;
      // The inline icons are drawn from a fixed local palette, independent of graph text.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path stroke="${ink}" stroke-width="2" fill="none" d="${paths[glyph]}"/></svg>`;
      cy.add({
        group: "nodes", data: {
          id: "n-" + node.id, name: fitLabel(node.label, 23), ink, fill: dark ? color : fill, shape,
          icon: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg),
        },
        position: work.positions.get(node.id) ?? preset.get(node.id),
      });
    }
    for (const edge of work.edges) {
      if (typeof edge.object === "string") continue;
      const derived = edge.kind === "Calculated";
      cy.add({ group: "edges", classes: derived ? "derived" : "", data: {
        id: "e-" + edge.id, label: (derived ? "Calculated · " : "") + fitLabel(edge.predicate.label),
        source: "n-" + edge.subject.id, target: "n-" + edge.object.id,
      } });
    }
  });
}

function choices(work: Workspace): Map<string, Selection> {
  const map = new Map<string, Selection>();
  for (const node of work.nodes) map.set("n-" + node.id, { tag: "node", node });
  for (const edge of work.edges) map.set("e-" + edge.id, { tag: "edge", edge });
  return map;
}

function fit(cy: Core) {
  cy.fit(undefined, 56);
  if (cy.zoom() > 1.2) { cy.zoom(1.2); cy.center(); }
}

function Canvas({ work, selection, move, inspect, dark }: DrawingProps) {
  const root = useRef<HTMLDivElement>(null);
  const cy = useRef<Core | null>(null);
  const callbacks = useRef({ move, inspect });
  const targets = useRef(new Map<string, Selection>());
  const [focus, setFocus] = useState("");
  const [help, toggleHelp] = useState(false);
  const [scale, setScale] = useState(100);

  useEffect(() => { callbacks.current = { move, inspect }; }, [move, inspect]);
  useEffect(() => {
    const network = cytoscape({
      container: root.current!, layout: { name: "preset" }, elements: [],
      minZoom: 0.025, maxZoom: 3, boxSelectionEnabled: false, autounselectify: true,
    });
    cy.current = network;
    network.on("tap", "node, edge", event => {
      const chosen = targets.current.get(event.target.id());
      if (chosen) { setFocus(""); callbacks.current.inspect(chosen); }
    });
    network.on("dragfree", "node", event => callbacks.current.move(event.target.id().slice(2), { ...event.target.position() }));
    network.on("mouseover", "node, edge", event => event.target.addClass("highlight"));
    network.on("mouseout", "node, edge", event => event.target.removeClass("highlight"));
    network.on("zoom", () => setScale(Math.round(network.zoom() * 100)));
    const observer = new ResizeObserver(() => {
      if (root.current?.clientWidth) { network.resize(); fit(network); }
    });
    observer.observe(root.current!);
    return () => { observer.disconnect(); network.destroy(); cy.current = null; };
  }, []);
  const previous = useRef<Workspace | undefined>(undefined);
  useEffect(() => {
    const network = cy.current!;
    const changed = previous.current?.nodes !== work.nodes || previous.current.layout !== work.layout;
    previous.current = work;
    targets.current = choices(work);
    redraw(network, work, dark);
    if (changed) { fit(network); setFocus(""); }
  }, [work, dark]);
  useEffect(() => {
    const network = cy.current!;
    network.$(".focused").removeClass("focused");
    const id = focus || key(selection);
    if (id) network.getElementById(id).addClass("focused");
  }, [selection, focus, work, dark]);
  function zoom(factor: number) {
    const graph = cy.current!;
    graph.zoom({ level: graph.zoom() * factor,
      renderedPosition: { x: graph.width() / 2, y: graph.height() / 2 } });
  }
  function pan(x: number, y: number) { cy.current!.panBy({ x, y }); }
  function navigate(event: KeyboardEvent) {
    const keyName = event.key;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Enter"," ","Home","-","+","="].includes(keyName)) return;
    event.preventDefault();
    const network = cy.current!;
    const ids = [...targets.current.keys()];
    if (keyName === "Home") return fit(network);
    if (keyName === "+" || keyName === "=" || keyName === "-") return zoom(keyName === "-" ? 0.8 : 1.25);
    if (keyName === "Enter" || keyName === " ") {
      const choice = targets.current.get(focus || key(selection) || ids[0]);
      if (choice) inspect(choice);
      return;
    }
    const step = keyName === "ArrowLeft" || keyName === "ArrowUp" ? -1 : 1;
    const horizontal = keyName === "ArrowLeft" || keyName === "ArrowRight";
    if (event.shiftKey) return pan(horizontal ? -60 * step : 0, horizontal ? 0 : -60 * step);
    const group = ids.filter(id => id.startsWith(horizontal ? "n-" : "e-"));
    if (!group.length) return;
    let index = group.indexOf(focus || key(selection));
    if (index < 0 && step < 0) index = 0;
    const id = group[(index + group.length + step) % group.length];
    setFocus(id);
    network.center(network.getElementById(id));
  }
  const focused = targets.current.get(focus) ?? selection;
  return <>
    <div ref={root} tabIndex={0} role="application" className="pc-cy" aria-label="Interactive graph"
      aria-describedby="pc-shortcuts" onKeyDown={navigate} onBlur={() => setFocus("")}/>
    <div className="pc-zoom">
      <Control icon="add" text="Zoom in" action={() => zoom(1.25)}/>
      <span>{scale}%</span>
      <Control icon="remove" text="Zoom out" action={() => zoom(0.8)}/>
      <Control icon="fit" text="Fit graph" action={() => fit(cy.current!)}/>
      <Control icon="keyboard" text="Graph navigation" pressed={help} action={() => toggleHelp(!help)}/>
    </div>
    <div className={help ? "pc-shortcuts" : "pc-visually-hidden"} id="pc-shortcuts">
      Left and right select nodes. Up and down select links. Enter inspects. Shift and arrows pan.
      Plus and minus zoom. Home fits all.
      {help && <div>
        <Control icon="back" text="Pan left" action={() => pan(60,0)}/>
        <Control icon="next" text="Pan right" action={() => pan(-60,0)}/>
        <button onClick={() => pan(0,60)}>Up</button><button onClick={() => pan(0,-60)}>Down</button>
      </div>}
    </div>
    <div className="pc-detail" aria-live="polite">
      {focused && <button onClick={() => inspect(focused)}>{detail(focused)}<Icon name="chevron" size={14}/></button>}
    </div>
  </>;
}

function Preview({ work, inspect, groups, expand, busy }: DrawingProps) {
  return <div className="pc-preview">
    <div className="pc-orbit" aria-hidden="true"/>
    <div className="pc-start">
      <span className="pc-suptitle">Starting point</span>
      <button onClick={() => inspect({ tag: "node", node: work.seed })}>
        <Icon name="diamond" size={22} /> {work.seed.label}
      </button>
      <p>Choose a connection to explore</p>
    </div>
    <div className="pc-choices">
      {groups.slice(0, 4).map((group, i) => <button key={group.direction + group.predicate.id}
        disabled={busy} onClick={() => expand(group)}>
        <span style={{ color: palette[i][0], background: palette[i][1] }}>{group.count}</span>
        <strong>{group.predicate.label}
          <small>{group.direction === "in" ? "Incoming" : "Outgoing"}</small>
        </strong>
        <Icon name="add" size={15}/>
      </button>)}
    </div>
    {groups.length > 4 && <button className="pc-more" onClick={() => inspect({ tag: "node", node: work.seed })}>
      All connections <Icon name="next"/>
    </button>}
  </div>;
}

export function Drawing(props: DrawingProps) {
  const { work, dark } = props;
  const colors = styles(work.nodes);
  return <div className="pc-graph">
    {!work.edges.length ? <Preview {...props}/> : <Canvas {...props}/>}
    <div className="pc-legend" aria-label="Graph key">
      {Array.from(colors, ([type, [ink, fill, , icon]]) =>
        <span key={type} style={{ color: dark ? fill : ink }}>
          <Icon name={icon} size={14}/>{work.nodes.find(n => typeOf(n) === type)?.typeLabel ?? type}
        </span>)}
      <span><i/>Original</span><span><i className="pc-dashed"/>Calculated</span>
    </div>
  </div>;
}

function NodeButton({ node, inspect }: { node: Item; inspect: Common["inspect"] }) {
  return <button className="pc-text" onClick={() => inspect({ tag: "node", node })}>{node.label}</button>;
}
function Row({ fact, inspect, graphs, selected }: {
  fact: Fact; inspect: Common["inspect"]; graphs: Graph[]; selected: boolean;
}) {
  const { subject, object, predicate, kind } = fact;
  return <tr aria-selected={selected}>
    <td><NodeButton node={subject} inspect={inspect}/></td>
    <td><button className="pc-link" onClick={() => inspect({ tag: "edge", edge: fact })}>{predicate.label}</button></td>
    <td>{typeof object === "string" ? label(object) : <NodeButton node={object} inspect={inspect}/>}</td>
    <td>
      <Badge kind={kind}/><small>{source(graphs, fact.graph)}</small>
      {kind === "Calculated" && <button className="pc-link" onClick={() => inspect({ tag: "why", edge: fact })}>Why?</button>}
    </td>
  </tr>;
}

export function FactsTable({ work, inspect, selection, graphs }: Common & { graphs: Graph[] }) {
  return <div className="pc-results" tabIndex={0} role="region" aria-label="Loaded records">
    <table>
      <caption>Connections · {work.edges.length}</caption>
      <thead><tr>{["From", "Relationship", "To", "Evidence"].map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
      <tbody>{work.edges.map(fact => <Row key={fact.id} fact={fact} inspect={inspect} graphs={graphs}
        selected={key(selection) === "e-" + fact.id}/>)}</tbody>
    </table>
    {!work.edges.length && <p>Select a relationship in Details to add connections.</p>}
    <table>
      <caption>Nodes · {work.nodes.length}</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Evidence</th></tr></thead>
      <tbody>{work.nodes.map(node => <tr key={node.id} aria-selected={key(selection) === "n-" + node.id}>
        <td><NodeButton node={node} inspect={inspect}/></td><td>{node.typeLabel}</td>
        <td><Badge kind={node.kind}/><small>{source(graphs, node.graph)}</small></td>
      </tr>)}</tbody>
    </table>
  </div>;
}
