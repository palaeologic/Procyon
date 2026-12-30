from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from rdflib import Dataset
from rdflib.namespace import PROV, RDF, RDFS

from release.builder import DEMO, VERSIONS, build, project, seal, validate_graphs
from release.publish import publish
from release.rdf import FACT, GRAPH, RUN, TERM, validate_and_export
from release.reasoner import chains, infer, statement


class ReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw, cls.rdf = build()
        cls.parts = json.loads(cls.raw)["graphs"]
        cls.by_id = {p["id"]: p for p in cls.parts}

    def test_scoped_counts_reviews_and_proof_coverage(self):
        for graph, expected in (("a", 26), ("b", 1)):
            records = self.by_id[graph]
            calc = self.by_id["c" + graph]
            self.assertEqual(calc["audience"], records["audience"])
            self.assertEqual(set(calc["requires"]), {graph, "schema"})
            self.assertEqual(expected, sum(f["p"] == "recordedReceptor" for f in records["facts"]))
            self.assertEqual(expected, sum(f["p"] == "recordedAssociation" for f in calc["facts"]))
            originals = {f["id"] for g in [records, self.by_id["schema"]] for f in g["facts"]}
            for f in calc["facts"]:
                self.assertTrue(set(f["proof"]["premises"]).issubset(originals))
        notes = [f for f in self.by_id["a"]["facts"] if f.get("review")]
        self.assertEqual(len(notes), 3)
        self.assertTrue(all("value" in f and "o" not in f for f in notes))

    def test_rebuild_is_identical_despite_shuffled_rows(self):
        rows = json.loads((DEMO / "records.json").read_bytes())["graphs"][0]
        rows["links"].reverse()
        rows["items"].reverse()
        records, conclusions = project(rows, self.by_id["schema"], False)
        self.assertEqual(records, self.by_id["a"])
        self.assertEqual(conclusions, self.by_id["ca"])
        self.assertEqual(build(), (self.raw, self.rdf))

    def test_bounded_chain_and_cycle(self):
        chain = [dict(s=str(i), o=str(i + 1), id=str(i)) for i in range(5)]
        chain.append(dict(s="2", o="0", id="cycle"))
        witnesses = list(chains(chain, 4))
        self.assertIn(("0", "4", ["0", "1", "2", "3"]), witnesses)
        self.assertTrue(all(start != end and len(path) <= 4 for start, end, path in witnesses))
        self.assertFalse(any(s == "0" and o == "5" for s, o, path in witnesses))
        self.assertEqual(witnesses, list(chains(reversed(chain), 4)))
        with self.assertRaises(ValueError):
            list(chains(chain, 5))

    def test_denies_mixed_audiences_corruption_and_forbidden_terms(self):
        with self.assertRaises(ValueError):
            infer(self.by_id["b"], self.by_id["schema"], self.by_id["ca"], VERSIONS)
        with self.assertRaises(ValueError):
            build(prohibited=["recordedReceptor"])
        with self.assertRaises(ValueError):
            build(prohibited=[str(RDFS.subPropertyOf)])
        changed = deepcopy(self.parts)
        changed[2]["facts"][0]["proof"]["premises"].clear()
        with self.assertRaises(ValueError):
            validate_graphs(changed, [])

    def test_shacl_detects_an_invalid_target_even_when_link_is_well_formed(self):
        changed = deepcopy(self.parts)
        a = changed[1]
        a["facts"].append(statement(a, "target014", "includesAllele", "orf006"))
        seal(a)
        with self.assertRaises(ValueError):
            validate_and_export(changed, {}, (DEMO / "shapes.ttl").read_bytes(), [], VERSIONS)

    def test_rdf_preserves_named_graph_and_reasons(self):
        ds = Dataset()
        ds.parse(data=self.rdf, format="nquads")
        original, calc = ds.graph(GRAPH.a), ds.graph(GRAPH.ca)
        self.assertIn((TERM.recordedReceptor, RDFS.subPropertyOf, TERM.recordedAssociation),
                      ds.graph(GRAPH.schema))
        for fact in self.by_id["ca"]["facts"]:
            triple = TERM[fact["s"]], TERM[fact["p"]], TERM[fact["o"]]
            self.assertIn(triple, calc)
            self.assertNotIn(triple, original)
            run = RUN[fact["proof"]["fingerprint"]]
            self.assertIn((FACT[fact["id"]], PROV.wasGeneratedBy, run), calc)
            self.assertIn((run, RDF.type, PROV.Activity), calc)
            for key in fact["proof"]["premises"]:
                self.assertIn((run, PROV.used, FACT[key]), calc)
        self.assertEqual(json.loads(self.raw)["rdfChecksum"], sha256(self.rdf).hexdigest())

    def test_rotation_revocation_and_failed_publication(self):
        with TemporaryDirectory() as parent:
            root = Path(parent) / "releases"
            publish(root, previous=True)
            older = (root / "current.json").read_bytes()
            publish(root)
            self.assertEqual((root / "previous.json").read_bytes(), older)
            self.assertEqual((root / "current.json").read_bytes(), self.raw)
            with self.assertRaises(ValueError):
                publish(root, prohibited=["recordedAssociation"])
            self.assertEqual((root / "current.json").read_bytes(), self.raw)
            publish(root, failed="b")
            self.assertEqual(json.loads((root / "failed.json").read_bytes()), ["b", "cb"])
            self.assertEqual((root / "current.nq").read_bytes(), self.rdf)
            with self.assertRaises(ValueError):
                publish(root, rollback=True, prohibited=["recordedAssociation"])
            publish(root, rollback=True)
            self.assertEqual((root / "current.json").read_bytes(), older)
            self.assertEqual((root / "failed.json").read_bytes(), b"[]")
            self.assertEqual((root / "previous.json").read_bytes(), self.raw)
            (root / "previous.nq").write_bytes(b"invalid")
            with self.assertRaises(ValueError):
                publish(root, rollback=True)
            self.assertEqual((root / "current.json").read_bytes(), older)
