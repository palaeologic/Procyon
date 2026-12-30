import { useState } from "react";
import type { Fact, Item } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { save } from "./export";
import { Button, Copy, Dialog } from "./parts";
import { from } from "./words";
import { isItem } from "./workspace";

type Field = "name" | "description" | "rdfs_subPropertyOf" | "rdfs_subClassOf" | "rdfs_domain" | "rdfs_range" | "replace";
const FIELDS: Record<"class" | "relationship", [Field, string][]> = {
  class: [["name", "Name"], ["description", "Description"], ["rdfs_subClassOf", "Broader class"], ["replace", "Use another class instead"]],
  relationship: [["name", "Name"], ["description", "Description"], ["rdfs_subPropertyOf", "Broader relationship"], ["rdfs_domain", "Class it starts from"],
    ["rdfs_range", "Class it leads to"], ["replace", "Use another relationship instead"]],
};

/** For data stewards. It writes a proposal for the team that owns the definitions, and changes nothing here. */
export function ProposeButton({ item, facts }: { item: Item; facts: Fact[] }) {
  const [open, setOpen] = useState(false);
  return <section><Button icon="ask" label="Suggest a change" onClick={() => setOpen(true)}/>
    <p className="hint">Writes a file for review. Nothing changes here.</p>
    {open && <Proposal item={item} facts={facts} close={() => setOpen(false)}/>}</section>;
}

function Proposal({ item, facts, close }: { item: Item; facts: Fact[]; close: () => void }) {
  const { graphs, snapshot } = useData();
  const schema = useAnswer("schema", {}).last?.data;
  const category = item.category === "class" ? "class" : "relationship";
  const [field, setField] = useState<Field>("name");
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const isText = field === "name" || field === "description";
  const choices = category === "class" || field === "rdfs_domain" || field === "rdfs_range" ? schema?.classes : schema?.relationships;
  const now = field === "name" ? item.label : field === "description" ? item.description ?? ""
    : facts.filter(fact => fact.subject.id === item.id && fact.predicate.id === field).map(({ object }) => isItem(object) ? object.label : object.value).join(", ");
  const title = FIELDS[category].find(([key]) => key === field)![1];
  const wanted = isText ? text.trim() : choices?.find(term => term.item.id === text)?.item.label ?? "";
  const source = graphs.find(({ id }) => id === item.graph);
  const proposal = {
    v: 1, kind: "procyon-proposal", term: item.id, label: item.label, change: { field, from: now || null, to: isText ? text.trim() : text },
    reason: reason.trim(), basedOn: { graph: item.graph, version: source?.version, snapshot },
  };
  const summary = [`Proposed change to ${category} "${item.label}" (${item.id})`, "", `${title}: ${now || "not set"} -> ${wanted}`, "", `Reason: ${reason.trim()}`,
    `Based on: ${from(graphs, item.graph)}`].join("\n");
  const ready = wanted !== "" && wanted !== now && reason.trim() !== "";
  return <Dialog title={`Suggest a change to ${item.label}`} onClose={close}>
    <p>The team that owns the definitions decides. Send them the file, or paste the text into their review tool.</p>
    <label>What should change<select value={field} onChange={event => { setField(event.target.value as Field); setText(""); }}>
      {FIELDS[category].map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
    <p className="hint">Now: {now || "not set"}</p>
    <label>{isText ? "New text" : "New value"}{field === "description" ? <textarea rows={3} maxLength={2000} value={text} onChange={event => setText(event.target.value)}/>
      : isText ? <input maxLength={200} value={text} onChange={event => setText(event.target.value)}/>
        : <select value={text} onChange={event => setText(event.target.value)}><option value="">Choose…</option>
          {choices?.filter(term => term.item.id !== item.id).map(term => <option key={term.item.id} value={term.item.id}>{term.item.label}</option>)}</select>}</label>
    <label>Why<textarea rows={3} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)}/></label>
    {ready && <><pre>{summary}</pre><div className="row">
      <Button kind="main" icon="save" label="Download the file" onClick={() => save(`proposal-${item.id}.json`, "application/json", JSON.stringify(proposal, null, 2) + "\n")}/>
      <Copy text={summary} label="Copy the text"/></div></>}
  </Dialog>;
}
