"""Offline admission for an externally published, closed v1 RDF projection."""

from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import re

from .builder import ID, validate_graphs
from .rdf import validate_and_export
from .reasoner import digest, require, statement

VERSIONS = {"v", "ontology", "reasoner", "mapping", "release"}
CATALOG = {"id", "origin", "audience", "kind", "role", "requires"}
META = {"state", "sourceAt", "releasedAt", "staleAt", "version", "items", "facts",
        "checksum", "count"}
ROLES = {"records": ["ontology"], "conclusions": ["records", "ontology"], "ontology": []}
VERSION = re.compile(r"[0-9]{1,10}(?:\.[0-9]{1,10}){0,3}")


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def profile_digest(graph):
    """Pin catalog, item declarations, literal assertions and all ontology statements."""
    fixed = {k: graph[k] for k in CATALOG}
    fixed["items"] = graph["items"]
    declarations = [{k: v for k, v in f.items() if k != "id"}
                    for f in graph["facts"] if graph["role"] == "ontology" or "value" in f]
    fixed["declarations"] = sorted(digest(row) for row in declarations)
    return digest(fixed)


def check_partition(graph, graphs, approved):
    require(set(graph) == CATALOG | META)
    require(profile_digest(graph) == approved[graph["id"]])
    require(VERSION.fullmatch(graph["version"]))
    require(graph["kind"] == ("Calculated" if graph["role"] == "conclusions" else "Original"))
    require([graphs[k]["role"] for k in graph["requires"]] == ROLES[graph["role"]])
    source, release, deadline = [datetime.strptime(graph[key], "%Y-%m-%dT%H:%M:%SZ")
                                 for key in ["sourceAt", "releasedAt", "staleAt"]]
    require(source <= release < deadline)
    require(type(graph["count"]) is int and graph["count"] == len(graph["facts"]))
    require(graph["checksum"] == digest({k: graph[k] for k in ("items", "facts")}))
    for key in ["items", "facts"]:
        require(isinstance(graph[key], list))
        ids = [row["id"] for row in graph[key]]
        require(ids == sorted(set(ids)) and all(ID.fullmatch(v) for v in ids))

    dependencies = [graphs[k] for k in graph["requires"]]
    types = {x["id"]: x for dep in dependencies for x in dep["items"]}
    for item in graph["items"]:
        fields = {"id", "label", "category", "type", "typeLabel"}
        require(set(item) in (fields, fields | {"description"}))
        require(all(isinstance(v, str) and 0 < len(v) <= 2048 for v in item.values()))
        require(ID.fullmatch(item["type"]))
        if graph["role"] == "records":
            require(item["category"] == "entity" and types[item["type"]]["category"] == "class")
            require(item["typeLabel"] == types[item["type"]]["label"])
        else:
            require(graph["role"] == "ontology" and item["category"] in {"class", "rule", "relationship"})

    for fact in graph["facts"]:
        literal = "value" in fact
        review = fact.get("review", False)
        require(type(review) is bool and (not review or literal))
        if literal:
            require(graph["role"] == "records")
            require(isinstance(fact["value"], str) and 0 < len(fact["value"]) <= 2048)
        row = statement(graph, fact["s"], fact["p"], fact["value" if literal else "o"],
                        literal=literal, review=review)
        if graph["role"] == "conclusions":
            row["proof"] = fact["proof"]  # validate_graphs reconstructs this independently.
        require(row == fact)


def verify(manifest, policy_path):
    """Return a file pin for the operator. Do not copy data or update grants."""
    policy_path = Path(policy_path)
    manifest = Path(manifest)
    require(manifest.suffix == ".json")
    policy = json.loads(policy_path.read_bytes(), object_pairs_hook=unique)
    require(set(policy) == {"versions", "prohibited", "namespace", "iri", "shapesChecksum", "approved"})
    namespace = policy["namespace"]
    require(re.fullmatch(r"urn:[a-z0-9-]{2,40}:", namespace))
    versions = policy["versions"]
    require(set(versions) == VERSIONS and versions["v"] == 1)
    require(all(VERSION.fullmatch(versions[k]) for k in VERSIONS - {"v"}))
    prohibited = policy["prohibited"]
    require(isinstance(prohibited, list) and prohibited)

    raw = manifest.read_bytes()
    bundle = json.loads(raw, object_pairs_hook=unique)
    require(set(bundle) == VERSIONS | {"graphs", "validation", "rdfChecksum"})
    require(type(bundle["v"]) is int and all(bundle[k] == v for k, v in versions.items()))
    require(bundle["validation"] == "passed" and isinstance(bundle["graphs"], list))
    graphs = {g["id"]: g for g in bundle["graphs"]}
    require(graphs and set(graphs) == set(policy["approved"]))
    for graph in bundle["graphs"]:
        check_partition(graph, graphs, policy["approved"])
    validate_graphs(bundle["graphs"], prohibited, versions)
    aliases = policy["iri"]
    relations = {x["id"] for g in graphs.values() for x in g["items"]
                 if x["category"] == "relationship"}
    require(set(aliases) <= relations and len(set(aliases.values())) == len(aliases))
    require(all(a not in prohibited and re.fullmatch(r"https?://[a-zA-Z0-9.#_/-]+", a)
                for a in aliases.values()))
    require(all(namespace + "term:" + key not in prohibited for key in relations))

    # Never parse the supplied N-Quads. Reconstruct the one permitted dataset,
    # including each proof, and compare the exact bytes with the supplied file.
    shapes = (policy_path.parent / "shapes.ttl").read_bytes()
    require(sha256(shapes).hexdigest() == policy["shapesChecksum"])
    expected = validate_and_export(bundle["graphs"], aliases, shapes, prohibited, versions, namespace)
    require(bundle["rdfChecksum"] == sha256(expected).hexdigest())
    require(manifest.with_suffix(".nq").read_bytes() == expected)
    return sha256(raw).hexdigest()
