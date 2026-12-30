"""Deterministic release rules. A call sees just one audience and its ontology."""

from collections import defaultdict, deque
from hashlib import sha256
import json


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def digest(value):
    return sha256(canonical(value)).hexdigest()


def require(condition):
    if not condition:
        raise ValueError("Invalid publication input")


def statement(graph, s, p, obj, *, literal=False, review=False):
    """Stable IDs qualify an occurrence by the asserting graph and its version."""
    f = {"s": s, "p": p, "value" if literal else "o": obj}
    if review:
        f["review"] = True
    f["id"] = digest([graph["id"], graph["version"], s, p, f.get("o"), f.get("value"), review])
    return f


def chains(edges, depth):
    """Yield the shortest, lexically first simple witness of each indirect membership."""
    require(isinstance(depth, int) and 2 <= depth <= 4)
    adjacency = defaultdict(list)
    for edge in sorted(edges, key=lambda e: (e["s"], e["o"], e["id"])):
        adjacency[edge["s"]].append(edge)
    for start in sorted(adjacency):
        seen = {start}
        queue = deque([(start, [])])
        while queue:
            node, path = queue.popleft()
            if len(path) >= depth:
                continue
            for edge in adjacency.get(node, ()):
                end = edge["o"]
                if end in seen:
                    continue
                seen.add(end)
                witness = [*path, edge["id"]]
                if len(witness) >= 2:
                    yield start, end, witness
                queue.append((end, witness))


def infer(records, ontology, output, versions):
    """Materialise only direct rdfs7 and explicitly declared bounded chains.

    Input and output contracts are independent of the demo files and web runtime.
    No inference consumes a previous conclusion or an unresolved review note.
    """
    require(records["role"] == "records" and ontology["role"] == "ontology")
    require(output["role"] == "conclusions" and output["audience"] == records["audience"])
    require(set(output["requires"]) == {records["id"], ontology["id"]})
    require(records["requires"] == [ontology["id"]])
    for graph in [records, ontology]:
        require(graph["kind"] == "Original" and graph["state"] == "released")
        require(all("proof" not in f for f in graph["facts"]))
    require(output["kind"] == "Calculated")
    inputs = defaultdict(list)
    for edge in records["facts"]:
        if "o" in edge and not edge.get("review"):
            inputs[edge["p"]].append(edge)

    results = {}
    for axiom in sorted(ontology["facts"], key=lambda a: a["id"]):
        relation = axiom["p"]
        edges = inputs[axiom["s"]]
        if relation == "subPropertyOf":
            rule = "rdfs7"
            witnesses = ((e["s"], e["o"], [e["id"]]) for e in edges)
        elif relation == "boundedTransitive":
            rule = "chain4"
            witnesses = chains(edges, 4)
        else:
            continue
        for start, end, path in witnesses:
            conclusion = statement(output, start, axiom["o"], end)
            premises = [*path, axiom["id"]]
            fingerprint = digest(["v1", versions["release"], versions["mapping"],
                                  versions["reasoner"], versions["ontology"], output["id"],
                                  output["version"], conclusion["id"], rule, premises])
            conclusion["proof"] = {"rule": rule, "premises": premises, "fingerprint": fingerprint}
            results.setdefault(conclusion["id"], conclusion)
    return list(results.values())
