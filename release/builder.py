"""Build the publisher's checked, sequence-free demo projection entirely offline."""

from collections import Counter
import json
from hashlib import sha256
from pathlib import Path
import re

from .reasoner import canonical, digest, infer, require, statement
from .rdf import validate_and_export

DEMO = Path(__file__).parent / "demo"
VERSIONS = {"v": 1, "release": "1.0.0", "mapping": "1.0", "reasoner": "1.0", "ontology": "1"}
ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


def partition(key, origin, role, audience, requires, latest=False):
    day = 30 if latest else 29
    return {
        "id": key, "origin": origin, "role": role, "audience": audience,
        "requires": requires, "version": "2" if latest else "1",
        "sourceAt": f"2026-12-{day-1}T09:00:00Z",
        "releasedAt": f"2026-12-{day}T09:00:00Z",
        "staleAt": f"2027-01-{day}T09:00:00Z",
        "kind": "Calculated" if role == "conclusions" else "Original",
        "state": "released", "items": [], "facts": []
    }


def seal(graph):
    graph["facts"].sort(key=lambda f: f["id"])
    graph["items"].sort(key=lambda item: item["id"])
    for key in ["items", "facts"]:
        ids = [row["id"] for row in graph[key]]
        require(len(ids) == len(set(ids)) and all(ID.fullmatch(v) for v in ids))
    graph["count"] = len(graph["facts"])
    graph["checksum"] = digest({k: graph[k] for k in ("items", "facts")})
    return graph


def vocabulary(spec):
    ontology = partition("schema", "Definitions", "ontology", "common", [])
    for category, group in [("class", "classes"), ("rule", "rules"), ("relationship", "relationships")]:
        for key, label, description, *types in spec[group]:
            ontology["items"].append({"id": key, "label": label, "description": description,
                                      "category": category, "type": category,
                                      "typeLabel": category.title()})
            if types:
                domain, target = types
                ontology["facts"].extend([statement(ontology, key, "domain", domain),
                                          statement(ontology, key, "range", target)])
    ontology["facts"].extend(statement(ontology, *row) for row in spec["axioms"])
    return seal(ontology)


def project(raw, ontology, previous):
    latest = bool(raw["new"]) and not previous
    records = partition(raw["id"], raw["origin"], "records", raw["audience"], ["schema"], latest)
    classes = {x["id"]: x["label"] for x in ontology["items"] if x["category"] == "class"}
    for key, label, class_id in raw["items"]:
        records["items"].append({"id": key, "label": label, "category": "entity",
                                 "type": class_id, "typeLabel": classes[class_id]})

    # Count occurrences before RDF set semantics erase repeats.
    rows = Counter(tuple(row) for row in raw["links"] if not previous or row not in raw["new"])
    repeats = set()
    for (s, p, o), n in rows.items():
        records["facts"].append(statement(records, s, p, o))
        if n > 1:
            repeats.add(s)
    for key in repeats:
        records["facts"].append(statement(records, key, "reviewNote",
                                          "A source row repeats an existing link. Counted once.",
                                          literal=True, review=True))
    for group in ["attributes", "reviews"]:
        records["facts"].extend(statement(records, *row, literal=True, review=group == "reviews")
                                for row in raw[group])
    calculations = partition("c" + raw["id"], "Derived · " + raw["audience"], "conclusions",
                             raw["audience"], [raw["id"], "schema"], latest)
    calculations["facts"] = infer(seal(records), ontology, calculations, VERSIONS)
    return [records, seal(calculations)]


def validate_graphs(graphs, prohibited, versions=VERSIONS):
    """Validate identities, evidence and policy within each declared dependency closure."""
    require(isinstance(prohibited, list) and all(isinstance(p, str) and p for p in prohibited))
    by_id = {g["id"]: g for g in graphs}
    require(len(by_id) == len(graphs))
    identities = {}
    for graph in graphs:
        require(ID.fullmatch(graph["id"]) and graph["audience"] and graph["state"] == "released")
        for item in graph["items"]:
            require(item == identities.setdefault(item["id"], item))
            if item["category"] == "relationship":
                require(item["id"] not in prohibited)
        dependencies = [by_id[key] for key in graph["requires"]]
        local = {item["id"]: item for g in [graph, *dependencies] for item in g["items"]}
        for fact in graph["facts"]:
            require(fact["s"] in local and local[fact["p"]]["category"] == "relationship")
            require(fact["p"] not in prohibited and ("o" not in fact or fact["o"] in local))
            require(("proof" in fact) == (graph["kind"] == "Calculated"))
            if "proof" in fact:
                require(local[fact["proof"]["rule"]]["category"] == "rule")
        if graph["kind"] == "Calculated":
            source, schema = dependencies
            expected = infer(source, schema, graph, versions)
            require(graph["facts"] == sorted(expected, key=lambda f: f["id"]))


def build(previous=False, prohibited=(), demo=DEMO):
    # The demo is a closed projection. Verify trusted bytes before parsing ANY RDF.
    policy = json.loads((demo / "policy.json").read_bytes())

    def approved(name):
        data = (demo / name).read_bytes()
        require(sha256(data).hexdigest() == policy["approved"][name])
        return data

    spec = json.loads(approved("ontology.json"))
    records = json.loads(approved("records.json"))
    shapes = approved("shapes.ttl")
    forbidden = [*policy["prohibited"], *prohibited]
    require(not set(spec["iri"].values()).intersection(forbidden))
    ontology = vocabulary(spec)
    graphs = [ontology]
    for group in records["graphs"]:
        graphs.extend(project(group, ontology, previous))
    validate_graphs(graphs, forbidden)
    rdf = validate_and_export(graphs, spec["iri"], shapes, forbidden, VERSIONS)
    bundle = dict(VERSIONS, validation="passed", graphs=graphs, rdfChecksum=sha256(rdf).hexdigest())
    return canonical(bundle), rdf
