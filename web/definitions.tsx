import { useMemo, useState } from "react";
import type { Item } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import "./definitions.css";
import { Details, isTerm } from "./details";
import { Diagram } from "./diagram";
import { useExplorer } from "./explorer";
import { ALL, pick, readOntology, tiesOf } from "./ontology";
import { Button, Icon, ListState } from "./parts";
import { TermsContext } from "./term";
import { TermList, TermSearch } from "./termlist";
import { number } from "./words";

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
  const drawn = useMemo(() => { const picked = ontology && pick(ontology, centre); return picked && { ...picked, ties: tiesOf(ontology, picked.ids) }; }, [ontology, centre]);
  const choose = (item: Item) => show({ kind: "item", item });
  if (["budget", "bytes"].includes(answer.last?.reason ?? "")) {
    return <TermsContext value={terms}><div className="explore definitions" data-plain>
      <main className="page" id="main"><h1>Definitions</h1><p className="lead">There are too many classes and links here to draw them, or to list them all at once. Find one by its name.</p><TermSearch selected={selected} choose={choose} find={find}/></main>
      <Details terms/></div></TermsContext>;
  }
  if (!ontology || !drawn) return <main className="page" id="main"><h1>Definitions</h1><ListState pages={answer} what="definitions"/></main>;
  if (!ontology.classes.size) return <main className="page" id="main"><h1>Definitions</h1><p>There are no definitions you can see.</p></main>;
  return <TermsContext value={terms}>
    <nav className="panels" aria-label="Panels">{([["search", "List", "table"], ["graph", "Graph", "explore"]] as const).map(([key, label, icon]) =>
      <button key={key} type="button" aria-current={panel === key ? "true" : undefined} onClick={() => setPanel(key)}><Icon name={icon}/>{label}</button>)}</nav>
    <div className="explore definitions" data-panel={panel} data-folded={folded || undefined}>
      <TermList ontology={ontology} selected={selected} choose={choose} find={find} reveal={() => { setFolded(false); setPanel("search"); }}/>
      <main className="workspace" id="main" aria-label="Definitions" tabIndex={-1}>
        <div className="toolbar">
          <span className="fold"><Button icon="panel" label={folded ? "Show the list of classes, links and rules" : "Hide the list of classes, links and rules"} hideLabel kind="quiet" pressed={!folded} onClick={() => setFolded(!folded)}/></span>
          <h1>{drawn.around ? `Around ${drawn.around.label}` : "Classes and their links"}</h1>
          {isLarge && <p className="hint">{!drawn.around ? `The ${number(drawn.ids.size)} classes with the most records, of ${number(ontology.classes.size)}. Select any class to see what is around it.`
            : <>{drawn.left > 0 && `${number(drawn.left)} more kinds are in the list. `}<Button label="Show the overview" kind="text" onClick={close}/></>}</p>}
          <span className="spacer"/>
          {drawn.ties.some(({ link }) => !link) && <span className="legend"><svg width="30" height="12" aria-hidden="true" className="is-kind"><path className="line" d="M1 6H18"/><path className="tip" d="M28 6L18 1V11Z"/></svg>Kind of</span>}
          {drawn.ties.some(({ link }) => link) && <span className="legend"><svg width="30" height="12" aria-hidden="true"><path className="line" d="M1 6H20"/><path className="tip" d="M28 6L19 1.5V10.5Z"/></svg>Link</span>}
        </div>
        <Diagram ontology={ontology} content={drawn} selected={selected} dark={dark} choose={choose} close={close}/>
      </main>
      <Details terms/>
    </div>
  </TermsContext>;
}
