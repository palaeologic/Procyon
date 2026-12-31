import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Item, RelationshipTerm } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { endsOf, openAtFirst, rowsOf, search, wayTo, type Ontology, type Row, type Section } from "./ontology";
import type { Pages } from "./pages";
import { Button, Icon, ListState, Mark, type IconName } from "./parts";
import { number } from "./words";

/** As many lines of the tree are open at first. */
const OPEN = 60;
/** More lines than that take long to draw, and nobody reads them all. */
const LISTED = 200;

interface Choice { selected?: string; choose: (item: Item) => void }

/** One search for everything, and below it the classes as a tree, the links and the rules. `reveal` makes room for it. */
export function TermList({ ontology, find, reveal, ...choice }: Choice & { ontology: Ontology; find: string; reveal: () => void }) {
  const { selected, choose } = choice, { classes, links, sections, loose } = ontology;
  const [text, setText] = useState(find), isLooking = !!text.trim();
  const [lists, setLists] = useState({ classes: true, links: false, rules: false });
  const [open, setOpen] = useState(() => openAtFirst(ontology, OPEN));
  const body = useRef<HTMLDivElement>(null);
  const found = useMemo(() => isLooking ? { classes: search(classes.values(), text), links: search(links.values(), text) } : undefined, [classes, links, text, isLooking]);
  const rules = useFound("rule", text), rulesFound = rules.last?.total ?? rules.last?.returned ?? 0;
  const all = found ? found.classes.length + found.links.length + rulesFound : 0;

  // What is selected on the canvas is shown here too, with everything above it open.
  useEffect(() => {
    if (!selected || isLooking) return;
    const isClass = ontology.classes.has(selected), way = isClass ? wayTo(ontology, selected).slice(0, -1) : [];
    setOpen(old => new Set([...old, ...way.map((_, i) => way.slice(0, i + 1).join(" "))]));
    setLists(old => ({ ...old, classes: old.classes || isClass, links: old.links || ontology.links.has(selected) }));
    const timer = setTimeout(() => body.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }));
    return () => clearTimeout(timer);
  }, [ontology, selected, isLooking]);
  useEffect(() => { if (text) body.current?.scrollTo(0, 0); }, [text]);

  const toggle = (path: string) => setOpen(old => { const next = new Set(old); if (!next.delete(path)) next.add(path); return next; });
  const fold = (key: keyof typeof lists) => ({ open: isLooking || lists[key], toggle: isLooking ? undefined : () => setLists(old => ({ ...old, [key]: !old[key] })) });
  const linkRows = (own: RelationshipTerm[], detail = false) => <Shortened items={own}>{link => <LinkRow key={link.item.id} ontology={ontology} link={link} detail={detail} {...choice}/>}</Shortened>;
  return <aside className="search" aria-label="Classes, links and rules">
    <div className="search-top"><Field text={text} setText={setText} first={found && (found.classes[0] ?? found.links[0])?.item} choose={choose} reveal={reveal}/></div>
    <div className="scrolls terms" ref={body} onKeyDown={onArrow}>
      {found && <Tally count={all} loading={rules.loading} clear={() => setText("")}/>}
      {(found?.classes ?? [...classes]).length > 0 && <Fold title="Classes" count={found?.classes.length ?? classes.size} {...fold("classes")}>
        {found ? <Shortened items={found.classes}>{({ item }) => <ClassRow key={item.id} ontology={ontology} id={item.id} detail {...choice}/>}</Shortened>
          : sections.map(section => <Group key={section.title ?? ""} section={section}><Tree ontology={ontology} section={section} open={open} toggle={toggle} {...choice}/></Group>)}</Fold>}
      {(found?.links ?? [...links]).length > 0 && <Fold title="Links and attributes" count={found?.links.length ?? links.size} {...fold("links")}>
        {found ? linkRows(found.links, true) : <>{sections.filter(({ links }) => links.length).map(section => <Group key={section.title ?? ""} section={section}>{linkRows(section.links)}</Group>)}
          {loose.length > 0 && <Group section={{ title: "Between any records" }}>{linkRows(loose)}</Group>}</>}</Fold>}
      {(rulesFound > 0 || !isLooking && !rules.last?.complete) && <Fold title="Rules" count={rules.last?.total} {...fold("rules")}>
        {!isLooking && <p className="hint">Rules add facts when data is released. Each of these facts is marked Calculated and explains itself.</p>}<Found pages={rules} what="rules" {...choice}/></Fold>}
    </div>
  </aside>;
}

/** The largest ontologies don't fit into one answer, so there is no tree and no drawing. Everything in them can still be found and read. */
export function TermSearch({ find, ...choice }: Choice & { find: string }) {
  const [text, setText] = useState(find);
  const lists = [["Classes", useFound("class", text)], ["Links and attributes", useFound("relationship", text)], ["Rules", useFound("rule", text)]] as const;
  const first = lists.flatMap(([, { last }]) => last?.data?.items ?? [])[0];
  return <><Field text={text} setText={setText} first={first} choose={choice.choose}/>
    <div className="terms" onKeyDown={onArrow}>
      {text.trim() && <Tally count={lists.reduce((sum, [, { last }]) => sum + (last?.total ?? 0), 0)} loading={lists.some(([, { loading }]) => loading)} clear={() => setText("")}/>}
      {lists.map(([title, pages]) => pages.last?.total !== 0 && <Fold key={title} title={title} count={pages.last?.total} open><Found pages={pages} what={title.toLowerCase()} {...choice}/></Fold>)}</div></>;
}

/** What someone looks for. Enter opens the first that was found, and a key leads here from anywhere on the page. */
function Field({ text, setText, first, choose, reveal }: { text: string; setText: (text: string) => void; first?: Item; choose: (item: Item) => void; reveal?: () => void }) {
  const input = useRef<HTMLInputElement>(null), latest = useRef(reveal);
  latest.current = reveal;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.target instanceof HTMLElement && event.target.closest("input, textarea, select, dialog")) return;
      event.preventDefault();
      latest.current?.();
      setTimeout(() => input.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <div className="search-bar" role="search"><Icon name="search"/>
    <input ref={input} type="search" aria-label="Find classes, links and rules" placeholder="Class, link or rule" value={text} maxLength={96} autoComplete="off" spellCheck={false}
      onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && first) choose(first); }}/></div>;
}

/** How much was found, or what to do when it is nothing. */
function Tally({ count, loading, clear }: { count: number; loading: boolean; clear: () => void }) {
  return <><div className="count"><p role="status">{count ? `${number(count)} found` : loading ? "Looking…" : "Nothing found"}</p><Button label="Clear search" kind="text" onClick={clear}/></div>
    {!count && !loading && <p className="nothing">Check the spelling, or try a part of the name.</p>}</>;
}

const useFound = (category: "class" | "relationship" | "rule", text: string) => useAnswer("search", { text, category, limit: 50 }, text ? 180 : 0);
/** What the server finds, page by page. */
function Found({ pages, what, ...choice }: Choice & { pages: Pages<"search">; what: string }) {
  const { types } = useData(), items = pages.all.flatMap(page => page.data?.items ?? []);
  return <><ul>{items.map(item => <li key={item.id} className="entry"><Term item={item} detail={item.description} count={types.find(type => type.item.id === item.id)?.count} {...choice}/></li>)}</ul><ListState pages={pages} what={what}/></>;
}

/** A list that can be opened. Its title stays in view, also when the lists above it are long. */
function Fold({ title, count, open, toggle, children }: { title: string; count?: number; open: boolean; toggle?: () => void; children: ReactNode }) {
  const id = useId(), name = <>{title}{count !== undefined && <small>{number(count)}</small>}</>;
  return <><h2>{toggle ? <button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}><Icon name={open ? "unfolded" : "right"} size={15}/>{name}</button> : <span>{name}</span>}</h2>
    <div id={id} role="region" aria-label={title} hidden={!open}>{open && children}</div></>;
}

function Group({ section: { title }, children }: { section: Pick<Section, "title">; children: ReactNode }) {
  return <>{title && <h3>{title}</h3>}{children}</>;
}

/** The beginning of a long list, and the rest on a click. */
function Shortened<T>({ items, children }: { items: T[]; children: (item: T) => ReactNode }) {
  const [most, setMost] = useState(LISTED);
  return <><ul>{items.slice(0, most).map(children)}</ul>{items.length > most && <Button label={`Show ${number(Math.min(LISTED, items.length - most))} more`} kind="text" onClick={() => setMost(most + LISTED)}/>}</>;
}

function Tree({ ontology, section, open, toggle, ...choice }: Choice & { ontology: Ontology; section: Section; open: ReadonlySet<string>; toggle: (path: string) => void }) {
  return <Shortened items={rowsOf(ontology, section.top, open)}>{row => <ClassRow key={row.path} ontology={ontology} id={row.term.item.id} row={row} toggle={() => toggle(row.path)} {...choice}/>}</Shortened>;
}

/** What each line says: which one it is, what tells it from others, and how many records or links it has. */
function Term({ item, detail, icon, count = 0, selected, choose }: Choice & { item: Item; detail?: string; icon?: IconName; count?: number }) {
  const { lookOf } = useData(), isClass = item.category === "class";
  return <button type="button" className="term" aria-current={item.id === selected || undefined} onClick={() => choose(item)}>
    {isClass ? <Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={24}/> : <Icon name={icon ?? lookOf(item).icon} size={16}/>}<span>{item.label}{detail && <small>{detail}</small>}</span>
    {count > 0 && <b>{number(count)}<span className="unseen">{isClass ? " records" : " links"}</span></b>}</button>;
}

/** A line of the tree has its `row`. Everywhere else the classes around it aren't there, so with `detail` it says which one it is. */
function ClassRow({ ontology, id, row, toggle, detail, ...choice }: Choice & { ontology: Ontology; id: string; row?: Row; toggle?: () => void; detail?: boolean }) {
  const { item, broader, records } = ontology.classes.get(id)!, level = row?.level ?? 0;
  const above = broader.flatMap(id => ontology.classes.get(id)?.item.label ?? []).join(", ");
  return <li className="entry" aria-level={level + 1} style={{ paddingLeft: Math.min(level, 5) * 13 + Math.max(level - 5, 0) * 4 }}>
    {row && (row.open === undefined ? <span className="leaf"/> : <button type="button" className="unfold" aria-expanded={row.open} aria-label={`Kinds of ${item.label}`} onClick={toggle}><Icon name={row.open ? "unfolded" : "right"} size={14}/></button>)}
    <Term item={item} detail={detail ? [above && `Kind of ${above}`, ontology.home.get(id)?.title].filter(Boolean).join(" · ") : undefined} count={records} {...choice}/></li>;
}

function LinkRow({ ontology, link, detail, ...choice }: Choice & { ontology: Ontology; link: RelationshipTerm; detail?: boolean }) {
  const { item, literal, links, holds } = link, { from, to } = endsOf(ontology, link);
  const names = (ids: string[]) => ids.map(id => ontology.classes.get(id)?.item.label).filter(Boolean).join(" or ");
  const start = names(from), end = literal ? holds ?? "text" : names(to), title = detail && ontology.sections.length > 1 && ontology.home.get(item.id)?.title;
  const ends = literal ? [start, end].filter(Boolean).join(" · ") : start || end ? `${start || "Anything"} → ${end || "anything"}` : "Between any records";
  return <li className="entry"><Term item={item} detail={title ? `${ends} · ${title}` : ends} icon={literal ? "table" : undefined} count={links} {...choice}/></li>;
}

/** Arrow keys go from line to line. To the right and left they open and close one, or go on to what is in it or around it. */
function onArrow(event: KeyboardEvent<HTMLElement>) {
  const here = (event.target as HTMLElement).closest<HTMLElement>(".entry, h2");
  if (!here || !/^Arrow/.test(event.key)) return;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(".entry, h2")], place = all.indexOf(here), fold = here.querySelector<HTMLElement>("[aria-expanded]");
  const go = (to?: HTMLElement) => to?.querySelector<HTMLElement>(".term, h2 > button")?.focus();
  if (event.key === "ArrowDown") go(all[place + 1]);
  else if (event.key === "ArrowUp") go(all[place - 1]);
  else if (fold?.getAttribute("aria-expanded") === String(event.key === "ArrowLeft")) fold.click();
  else if (event.key === "ArrowRight") go(all[place + 1]);
  else { const level = Number(here.ariaLevel); go(all.slice(0, place).findLast(one => one.matches("h2") || Number(one.ariaLevel) < level)); }
  event.preventDefault();
}
