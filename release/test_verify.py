from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest

from release.builder import build, DEMO, seal
from release.reasoner import canonical
from release.verify import verify


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.manifest = Path(work.name) / "host.json"
        self.rdf = self.manifest.with_suffix(".nq")
        self.raw, self.nq = build()
        self.manifest.write_bytes(self.raw)
        self.rdf.write_bytes(self.nq)
        self.profile = DEMO / "verify.json"

    def test_pins_and_rejects_replaced_rdf_even_after_rehash(self):
        self.assertEqual(verify(self.manifest, self.profile), sha256(self.raw).hexdigest())
        changed = self.nq.replace(b"wasGeneratedBy", b"unrecognised", 1)
        self.assertNotEqual(changed, self.nq)
        self.rdf.write_bytes(changed)
        bundle = json.loads(self.raw)
        bundle["rdfChecksum"] = sha256(changed).hexdigest()
        self.manifest.write_bytes(canonical(bundle))
        with self.assertRaises(ValueError):
            verify(self.manifest, self.profile)

    def test_rejects_policy_drift_and_tampering(self):
        def new_field(g):
            g["unchecked"] = True

        def forged_label(g):
            g["items"][0]["label"] = "Unapproved"

        def missing_proof(g):
            del g["facts"][0]["proof"]

        def missing_conclusion(g):
            g["facts"].pop()

        def hidden_dependency(g):
            g["requires"].append("b")

        def quarantine(g):
            g["state"] = "quarantined"

        for i, mutate in [(0, new_field), (1, forged_label), (2, missing_proof),
                          (2, missing_conclusion), (2, hidden_dependency), (1, quarantine)]:
            with self.subTest(mutate.__name__):
                bundle = json.loads(self.raw)
                item = bundle["graphs"][i]
                mutate(item)
                seal(item)
                self.manifest.write_bytes(canonical(bundle))
                with self.assertRaises((ValueError, KeyError)):
                    verify(self.manifest, self.profile)

    def test_rejects_duplicate_fields(self):
        self.manifest.write_bytes(b'{"v":1,' + self.raw[1:])
        with self.assertRaises(ValueError):
            verify(self.manifest, self.profile)
