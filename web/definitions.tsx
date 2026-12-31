import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Item, RelationshipTerm } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import "./definitions.css";
import { Details, isTerm } from "./details";
import { Diagram } from "./diagram";
import { useExplorer } from "./explorer";
import { ALL, endsOf, openAtFirst, pick, readOntology, rowsOf, search, wayTo, type Ontology, type Section } from "./ontology";
import { Button, Icon, ListState, Mark } from "./parts";
import { TermsContext } from "./term";
import { number } from "./words";

/** As many lines of the tree are open at first. */
const OPEN = 60;

/** What the words in the data mean. For reading only: nothing on this page can change anything. `find` is what to look for at first. */
export function Definitions({ dark, browse, find = "" }: { dark: boolean; browse: (type: string) => void; find?: string }) {
  const { origins } = useData();
  const { show, selection, close } = useExplorer();
  const answer = useAnswer("schema", {}), schema = answer.last?.data;
  const ontology = useMemo(() => schema && readOntology(schema, origins), [schema, origins]);
  const terms = useMemo(() => ({ ontology, browse }), [ontology, browse]);
  const [folded, setFolded] = useState(false);
  /** On a narrow screen the list and the graph take turns. */
  const [panel, setPanel] = useState<"search" | "graph">(find ? "search" : "graph");
  const selected = isTerm(selection) && selection?.kind === "item" ? selection.item.id : undefined;
  // A small ontology stays as it is, whatever is selected.
  const isLarge = !!ontology && ontology.classes.size > ALL, centre = isLarge ? selected : undefined;
  const drawn = useMemo(() => ontology && pick(ontology, centre), [ontology, centre]);
  if (!ontology || !drawn) return <main className="page" id="main"><h1>Definitions</h1><ListState pages={answer} what="definitions"/></main>;
  if (!ontology.classes.size) return <main className="page" id="main"><h1>Definitions</h1><p>There are no definitions you can see.</p></main>;
  const choose = (item: Item) => show({ kind: "item", item });
  return <TermsContext value={terms}>
    <nav className="panels" aria-label="Panels">{([["search", "List", "table"], ["graph", "Graph", "explore"]] as const).map(([key, label, icon]) =>
      <button key={key} type="button" aria-current={panel === key ? "true" : undefined} onClick={() => setPanel(key)}><Icon name={icon}/>{label}</button>)}</nav>
    <div className="explore definitions" data-panel={panel} data-folded={folded || undefined}>
      <Panel ontology={ontology} selected={selected} choose={choose} find={find} reveal={() => { setFolded(false); setPanel("search"); }}/>
      <main className="workspace" id="main" aria-label="Definitions" tabIndex={-1}>
        <div className="toolbar">
          <span className="fold"><Button icon="panel" label={folded ? "Show the list of classes, links and rules" : "Hide the list of classes, links and rules"} hideLabel kind="quiet" pressed={!folded} onClick={() => setFolded(!folded)}/></span>
          <h1>{drawn.around ? `Around ${drawn.around.label}` : "Classes and their links"}</h1>
          {isLarge && <p className="hint">{!drawn.around ? `The ${number(drawn.ids.size)} classes with the most records, of ${number(ontology.classes.size)}. Select any class to see what is around it.`
            : <>{drawn.left > 0 && `${number(drawn.left)} more kinds are in the list. `}<Button label="Show the overview" kind="text" onClick={close}/></>}</p>}
          <span className="spacer"/>
          <span className="legend"><svg width="30" height="12" aria-hidden="true" className="is-kind"><path className="line" d="M1 6H18"/><path className="tip" d="M28 6L18 1V11Z"/></svg>Kind of</span>
          <span className="legend"><svg width="30" height="12" aria-hidden="true"><path className="line" d="M1 6H20"/><path className="tip" d="M28 6L19 1.5V10.5Z"/></svg>Link</span>
        </div>
        <Diagram ontology={ontology} ids={drawn.ids} selected={selected} dark={dark} choose={choose}/>
      </main>
      <Details terms/>
    </div>
  </TermsContext>;
}

/** One search for everything, and below it the classes as a tree, the links and the rules. */
function Panel({ ontology, selected, choose, find, reveal }: { ontology: Ontology; selected?: string; choose: (item: Item) => void; find: string; reveal: () => void }) {
  const [text, setText] = useState(find);
  const [lists, setLists] = useState({ classes: true, links: false, rules: false });
  const [open, setOpen] = useState(() => openAtFirst(ontology, OPEN));
  const input = useRef<HTMLInputElement>(null), body = useRef<HTMLDivElement>(null);
  const isLooking = !!text.trim();
  const found = useMemo(() => isLooking ? { classes: search(ontology.classes.values(), text), links: search(ontology.links.values(), text) } : undefined, [ontology, text, isLooking]);
  const rules = useAnswer("search", { text, category: "rule", limit: 50 }, text ? 180 : 0), rulesFound = rules.all.flatMap(page => page.data?.items ?? []);

  // What is selected on the canvas is shown here too, with everything above it open.
  useEffect(() => {
    if (!selected || isLooking) return;
    if (ontology.classes.has(selected)) {
      const way = wayTo(ontology, selected).slice(0, -1);
      setOpen(old => new Set([...old, ...way.map((_, i) => way.slice(0, i + 1).join(" "))]));
    }
    setLists(old => ({ ...old, classes: old.classes || ontology.classes.has(selected), links: old.links || ontology.links.has(selected) }));
    const timer = setTimeout(() => body.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }));
    return () => clearTimeout(timer);
  }, [ontology, selected, isLooking]);
  useEffect(() => { if (text) body.current?.scrollTo(0, 0); }, [text]);
  const latest = useRef(reveal);
  latest.current = reveal;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.target instanceof HTMLElement && event.target.closest("input, textarea, select, dialog")) return;
      event.preventDefault();
      latest.current();
      setTimeout(() => input.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const toggle = (path: string) => setOpen(old => { const next = new Set(old); if (!next.delete(path)) next.add(path); return next; });
  const list = (key: keyof typeof lists, title: string, count: number | undefined, content: ReactNode) =>
    <Fold title={title} count={count} open={isLooking || lists[key]} toggle={isLooking ? undefined : () => setLists(old => ({ ...old, [key]: !old[key] }))}>{content}</Fold>;
  const row = { selected, choose }, all = found ? found.classes.length + found.links.length + (rules.last?.total ?? rulesFound.length) : 0;
  return <aside className="search" aria-label="Classes, links and rules">
    <div className="search-top"><div className="search-bar" role="search"><Icon name="search"/>
      <input ref={input} type="search" aria-label="Find classes, links and rules" placeholder="Class, link or rule" value={text} maxLength={96} autoComplete="off" spellCheck={false} onChange={event => setText(event.target.value)}
        onKeyDown={event => { const [first] = [...found?.classes ?? [], ...found?.links ?? []]; if (event.key === "Enter" && first) choose(first.item); }}/></div></div>
    <div className="scrolls terms" ref={body} onKeyDown={onArrow}>
      {found ? <>
        <div className="count"><p role="status">{all ? `${number(all)} found` : rules.loading ? "Looking…" : "Nothing found"}</p>
          <Button label="Clear search" kind="text" onClick={() => setText("")}/></div>
        {!all && !rules.loading && <p className="nothing">Check the spelling, or try a part of the name.</p>}
        {found.classes.length > 0 && list("classes", "Classes", found.classes.length, <Shortened items={found.classes}>{({ item }) => <ClassRow key={item.id} ontology={ontology} id={item.id} detail {...row}/>}</Shortened>)}
        {found.links.length > 0 && list("links", "Links and attributes", found.links.length, <Shortened items={found.links}>{link => <LinkRow key={link.item.id} ontology={ontology} link={link} detail {...row}/>}</Shortened>)}
      </> : <>
        {list("classes", "Classes", ontology.classes.size, ontology.sections.map(section => <Group key={section.title ?? ""} section={section}><Tree ontology={ontology} section={section} open={open} toggle={toggle} {...row}/></Group>))}
        {list("links", "Links and attributes", ontology.links.size, <>{ontology.sections.filter(({ links }) => links.length).map(section => <Group key={section.title ?? ""} section={section}><Shortened items={section.links}>{link => <LinkRow key={link.item.id} ontology={ontology} link={link} {...row}/>}</Shortened></Group>)}
          {ontology.loose.length > 0 && <Group section={{ title: "Between any records" }}><Shortened items={ontology.loose}>{link => <LinkRow key={link.item.id} ontology={ontology} link={link} {...row}/>}</Shortened></Group>}</>)}
      </>}
      {(rulesFound.length > 0 || !isLooking && !rules.last?.complete) && list("rules", "Rules", rules.last?.total, <>
        {!isLooking && <p className="hint">Rules add facts when data is released. Each of these facts is marked Calculated and explains itself.</p>}
        <ul>{rulesFound.map(rule => <li key={rule.id} className="entry"><button type="button" aria-current={rule.id === selected || undefined} onClick={() => choose(rule)}><Icon name="rule" size={16}/><span>{rule.label}{rule.description && <small>{rule.description}</small>}</span></button></li>)}</ul>
        <ListState pages={rules} what="rules"/></>)}
    </div>
  </aside>;
}

/** A list that can be opened. Its title stays in view, also when the lists above it are long. */
function Fold({ title, count, open, toggle, children }: { title: string; count?: number; open: boolean; toggle?: () => void; children: ReactNode }) {
  const id = useId();
  return <><h2>{toggle ? <button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}><Icon name={open ? "unfolded" : "right"} size={15}/>{title}{count !== undefined && <small>{number(count)}</small>}</button>
    : <span>{title}{count !== undefined && <small>{number(count)}</small>}</span>}</h2>
    <div id={id} role="region" aria-label={title} hidden={!open}>{open && children}</div></>;
}

function Group({ section: { title }, children }: { section: Pick<Section, "title">; children: ReactNode }) {
  return <>{title && <h3>{title}</h3>}{children}</>;
}

/** More lines than anyone reads take long to draw, so the rest waits for a click. */
function Shortened<T>({ items, children }: { items: T[]; children: (item: T) => ReactNode }) {
  const [most, setMost] = useState(200);
  return <><ul>{items.slice(0, most).map(children)}</ul>{items.length > most && <Button label={`Show ${number(Math.min(200, items.length - most))} more`} kind="text" onClick={() => setMost(most + 200)}/>}</>;
}

interface RowProps { ontology: Ontology; selected?: string; choose: (item: Item) => void }
function Tree({ ontology, section, open, toggle, ...row }: RowProps & { section: Section; open: ReadonlySet<string>; toggle: (path: string) => void }) {
  return <ul>{rowsOf(ontology, section.top, open).map(({ path, term, level, open }) => <ClassRow key={path} ontology={ontology} id={term.item.id} level={level} open={open} toggle={() => toggle(path)} {...row}/>)}</ul>;
}

/** `detail` says what tells it apart from others, for a list in which the classes around it aren't there. */
function ClassRow({ ontology, id, level = 0, open, toggle, detail, selected, choose }: RowProps & { id: string; level?: number; open?: boolean; toggle?: () => void; detail?: boolean }) {
  const { lookOf } = useData();
  const { item, broader, records } = ontology.classes.get(id)!;
  const above = broader.flatMap(id => ontology.classes.get(id)?.item.label ?? []).join(", ");
  return <li className="entry" aria-level={level + 1} style={{ paddingLeft: Math.min(level, 5) * 13 + Math.max(level - 5, 0) * 4 }}>
    {toggle && (open === undefined ? <span className="leaf"/> : <button type="button" className="unfold" aria-expanded={open} aria-label={`Kinds of ${item.label}`} onClick={toggle}><Icon name={open ? "unfolded" : "right"} size={14}/></button>)}
    <button type="button" className="term" aria-current={id === selected || undefined} onClick={() => choose(item)}><Mark look={lookOf({ ...item, category: "entity", type: id })} size={24}/>
      <span>{item.label}{detail && <small>{[above && `Kind of ${above}`, ontology.home.get(id)?.title].filter(Boolean).join(" · ")}</small>}</span>
      {records > 0 && <b>{number(records)}<span className="unseen"> records</span></b>}</button></li>;
}

function LinkRow({ ontology, link, detail, selected, choose }: RowProps & { link: RelationshipTerm; detail?: boolean }) {
  const { item, literal, links, holds } = link, { from, to } = endsOf(ontology, link);
  const names = (ids: string[]) => ids.map(id => ontology.classes.get(id)?.item.label).filter(Boolean).join(" or ");
  const start = names(from), end = literal ? holds ?? "text" : names(to), title = detail && ontology.sections.length > 1 && ontology.home.get(item.id)?.title;
  return <li className="entry"><button type="button" className="term" aria-current={item.id === selected || undefined} onClick={() => choose(item)}><Icon name={literal ? "table" : "out"} size={16}/>
    <span>{item.label}<small>{literal ? [start, end].filter(Boolean).join(" · ") : start || end ? `${start || "Anything"} → ${end || "anything"}` : "Between any records"}{title && ` · ${title}`}</small></span>
    {links > 0 && <b>{number(links)}<span className="unseen"> links</span></b>}</button></li>;
}

/** Arrow keys go from line to line, and to the right and left they open and close one. */
function onArrow(event: KeyboardEvent<HTMLElement>) {
  const here = (event.target as HTMLElement).closest<HTMLElement>(".entry, h2");
  if (!here || !/^Arrow/.test(event.key)) return;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(".entry, h2")], place = all.indexOf(here), fold = here.querySelector<HTMLElement>("[aria-expanded]");
  const go = (to?: HTMLElement) => to?.querySelector<HTMLElement>(".term, h2 > button")?.focus();
  if (event.key === "ArrowDown") go(all[place + 1]);
  else if (event.key === "ArrowUp") go(all[place - 1]);
  else if (fold && fold.getAttribute("aria-expanded") === String(event.key === "ArrowLeft")) fold.click();
  else if (event.key === "ArrowRight") go(all[place + 1]);
  else { const level = Number(here.ariaLevel); go(all.slice(0, place).findLast(one => one.matches("h2") || Number(one.ariaLevel) < level)); }
  event.preventDefault();
}
