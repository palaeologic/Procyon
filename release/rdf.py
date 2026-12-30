"""Portable N-Quads export. Evidence inherits its enclosing graph's audience."""

from pyshacl import validate
from rdflib import Dataset, Graph, Literal, Namespace, URIRef
from rdflib.namespace import DCTERMS, PROV, RDF, RDFS

from .reasoner import require

# These URNs are local to the synthetic publisher and never dereferenced.
TERM = Namespace("urn:demo:term:")
GRAPH = Namespace("urn:demo:graph:")
FACT = Namespace("urn:demo:fact:")
RUN = Namespace("urn:demo:proof:")


def describe_statement(g, f, term, versions):
    triple = term(f["s"]), term(f["p"]), term(f["o"]) if "o" in f else Literal(f["value"])
    g.add(triple)
    ref = FACT[f["id"]]
    g.add((ref, RDF.type, RDF.Statement))
    g.add((ref, RDF.type, PROV.Entity))
    for prop, node in zip((RDF.subject, RDF.predicate, RDF.object), triple):
        g.add((ref, prop, node))
    g.add((ref, DCTERMS.isPartOf, g.identifier))
    if "proof" not in f:
        return

    proof = f["proof"]
    activity = RUN[proof["fingerprint"]]
    g.add((ref, PROV.wasGeneratedBy, activity))
    g.add((activity, RDF.type, PROV.Activity))
    g.add((activity, DCTERMS.identifier, Literal(proof["fingerprint"])))
    g.add((activity, PROV.used, term(proof["rule"])))
    for key in ["release", "reasoner", "ontology", "mapping"]:
        g.add((activity, PROV.used, URIRef(f"urn:demo:{key}:{versions[key]}")))
    for index, key in enumerate(proof["premises"], start=1):
        g.add((activity, PROV.used, FACT[key]))
        g.add((activity, URIRef(f"{RDF}_{index}"), FACT[key]))
        g.add((ref, PROV.wasDerivedFrom, FACT[key]))


def validate_and_export(partitions, aliases, shape_bytes, prohibited, versions):
    shapes = Graph().parse(data=shape_bytes, format="turtle")
    dataset = Dataset()
    types = {"class": RDFS.Class, "relationship": RDF.Property, "rule": PROV.Plan}

    def term(key):
        return URIRef(aliases.get(key, TERM[key]))

    for part in partitions:
        graph = dataset.graph(GRAPH[part["id"]])
        graph.add((graph.identifier, DCTERMS.hasVersion, Literal(part["version"])))
        for item in part["items"]:
            node = term(item["id"])
            graph.add((node, RDF.type, types.get(item["category"], term(item["type"]))))
            graph.add((node, RDFS.label, Literal(item["label"])))
            if "description" in item:
                graph.add((node, RDFS.comment, Literal(item["description"])))
        for fact in part["facts"]:
            describe_statement(graph, fact, term, versions)
        require(not any(str(p) in prohibited for p in graph.predicates()))

    # Validate each audience separately. A type in a different record set must
    # never satisfy a required class constraint for this one.
    for part in partitions:
        projection = Graph()
        for key in [part["id"], *part["requires"]]:
            projection += dataset.graph(GRAPH[key])
        conforms, _, _ = validate(projection, shacl_graph=shapes, inference="none",
                                  do_owl_imports=False, advanced=False, js=False)
        require(conforms)
    # No blank nodes in these named graphs. Sorting is sufficient for stable bytes.
    lines = dataset.serialize(format="nquads").strip().split("\n")
    return ("\n".join(sorted(lines)) + "\n").encode()
