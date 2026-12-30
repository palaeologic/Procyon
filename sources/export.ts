/**
 * Writes what a source holds as one N-Triples file. The release step reads it like any other
 * ontology with instances, so every way in goes through the same checks afterwards.
 */
const OWL = "http://www.w3.org/2002/07/owl#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const DCTERMS = "http://purl.org/dc/terms/";

export type Datatype = "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "dateTime" | "time";
/** What people read. The description becomes the text in Definitions, or beside the record. */
export interface Words { label: string; description?: string }

/** Every method that defines or records something returns its address, for the calls that mention it. */
export class Export {
  /** `base` starts every address, such as `https://example.org/lab/`. `write` gets whole lines. */
  constructor(private readonly base: string, private readonly write: (lines: string) => void) {
    if (!/^https?:\/\/[^\s<>"{}|\\^`#?]+\/$/.test(base)) throw new Error("The base must be a web address that ends with a slash");
  }

  /** Names the data as a whole. Say this first. */
  about(title: string, version?: string) {
    this.state(this.base, [[RDF + "type", iri(OWL + "Ontology")], [DCTERMS + "title", literal(title)],
      ...(version ? [[OWL + "versionInfo", literal(version)] as Pair] : [])]);
  }

  class(name: string, words: Words, broader?: string): string {
    return this.define(plain(name), "Class", words, broader ? [[RDFS + "subClassOf", iri(broader)]] : []);
  }

  /** `owner` is the address of the class that has it. Two classes with a field of one name get two attributes. */
  attribute(owner: string, name: string, words: Words, datatype: Datatype = "string"): string {
    return this.define(`${local(owner)}_${plain(name)}`, "DatatypeProperty", words, [[RDFS + "domain", iri(owner)], [RDFS + "range", iri(XSD + datatype)]]);
  }

  link(owner: string, name: string, words: Words, to: string): string {
    return this.define(`${local(owner)}_${plain(name)}`, "ObjectProperty", words, [[RDFS + "domain", iri(owner)], [RDFS + "range", iri(to)]]);
  }

  /** `code` is a short reference that people know the record by, such as a catalogue number. */
  record(type: string, key: string, { label, description, code }: Words & { code?: string }): string {
    const address = this.address(type, key);
    this.state(address, [[RDF + "type", iri(type)], [RDFS + "label", literal(label)],
      ...(description ? [[DCTERMS + "description", literal(description)] as Pair] : []), ...(code ? [[DCTERMS + "identifier", literal(code)] as Pair] : [])]);
    return address;
  }

  /** Where a record is, or will be. A link may come before the record it leads to. */
  address(type: string, key: string): string {
    return `${this.base}id/${local(type)}-${encodeURIComponent(whole(key))}`;
  }

  value(record: string, attribute: string, value: string, datatype: Datatype = "string") {
    this.state(record, [[attribute, literal(value) + (datatype === "string" ? "" : `^^${iri(XSD + datatype)}`)]]);
  }

  connect(record: string, link: string, to: string) {
    this.state(record, [[link, iri(to)]]);
  }

  private define(name: string, kind: string, { label, description }: Words, more: Pair[]): string {
    const address = `${this.base}terms#${name}`;
    this.state(address, [[RDF + "type", iri(OWL + kind)], [RDFS + "label", literal(label)],
      ...(description ? [[RDFS + "comment", literal(description)] as Pair] : []), ...more]);
    return address;
  }

  private state(subject: string, pairs: Pair[]) {
    this.write(pairs.map(([predicate, object]) => `${iri(subject)} ${iri(predicate)} ${object} .\n`).join(""));
  }
}

type Pair = [predicate: string, object: string];
const iri = (address: string) => `<${address}>`;
/** Text can be cut in the middle of a character. Neither an address nor N-Triples can hold half of one. */
const whole = (text: string) => text.replace(/[\ud800-\udfff]/gu, "\ufffd");
/** JSON escapes text the way N-Triples does. */
const literal = (text: string) => JSON.stringify(whole(text));
/** Names of tables and fields can hold anything. In an address only these are sure to stay readable. */
const plain = (name: string) => name.replace(/[^A-Za-z0-9]+/g, "_");
const local = (address: string) => address.slice(address.indexOf("#") + 1);
