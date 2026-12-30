"""Versions over time: publish, check, rollback, late, quarantine and forget."""

from collections.abc import Callable, Iterable
import os
from random import Random
import unittest
from unittest.mock import patch

from release.errors import ReleaseError
from release.publish import check, forget, mark_late, publish, quarantine, rollback
from release.tests.support import AT, ONTOLOGY, RECORDS, ReleaseCase, by_id
from release.verify import verify

LATER = "2027-01-02T09:00:00Z"
MORE = ':d a :Part ; rdfs:label "Delta" .'


class PublishTests(ReleaseCase):
    def test_shuffled_input_and_a_second_run_give_the_same_bytes(self) -> None:
        lines = [f':r{i} a :Thing ; rdfs:label "R {i}" ; :holds :r{i * 7 % 40}, :r{i * 3 % 40} ;'
                 f' :size {i % 5}, {i} .\n' for i in range(40)]
        self.write("one.ttl", "".join(lines))
        self.publish()
        first = self.snapshot()
        for seed in range(3):
            Random(seed).shuffle(lines)
            half = len(lines) // 2
            self.write("one.ttl", "".join(lines[:half]))
            self.write("more.ttl", "".join(lines[half:]))
            self.config["graphs"][1]["files"] = [{"path": "more.ttl"}, {"path": "one.ttl"}]
            self.store.root = self.folder / f"again{seed}"
            self.publish()
            self.assertEqual(self.snapshot(), first)

    def test_publishing_the_same_again_changes_nothing(self) -> None:
        self.publish()
        before = self.snapshot()
        self.publish(at=LATER)
        self.assertEqual(self.snapshot(), before)

    def test_a_hidden_change_leaves_every_other_entry_alone(self) -> None:
        self.publish()
        self.write("one.ttl", RECORDS + MORE)
        self.publish(at=LATER, one="2")
        visible = {key: self.live()[key] for key in ("words", "one", "one-c")}
        self.assertIn("before", visible["one"])
        for n in (2, 3, 4):
            self.write("two.ttl", f':c a :Part ; rdfs:label "Gamma {n}" .')
            entries = self.publish(at=f"2027-02-0{n}T09:00:00Z", two=str(n))
            self.assertEqual({key: entries[key] for key in visible}, visible)
            self.assertEqual(entries["two"]["before"]["version"], str(n - 1))
            self.assertNotIn("before", entries["two"]["before"])
        for entry in (visible["one"], visible["one"]["before"], visible["one-c"]["before"]):
            self.store.check("graphs", entry["sha256"])
            self.store.check("rdf", entry["rdf"])

    def test_a_new_ontology_touches_only_the_digest_in_a_record_graph(self) -> None:
        old = self.publish()
        self.write("ontology.ttl", ONTOLOGY + ':Extra a rdfs:Class ; rdfs:label "Extra" .')
        new = self.publish(at=LATER, words="2")
        self.assertEqual(new["one"], {**old["one"], "requires": [
            {"id": "words", "sha256": new["words"]["sha256"]}]})
        self.assertEqual(new["one-c"]["version"], "1+2")
        self.assertEqual(new["one-c"]["before"], old["one-c"])
        self.assertEqual([each["id"] for each in new["one-c"]["requires"]], ["one", "words"])

    def test_a_change_needs_a_new_version(self) -> None:
        self.publish()
        before = self.snapshot()["active.json"]
        self.write("one.ttl", RECORDS + MORE)
        with self.assertRaisesRegex(ReleaseError, "^one: changed .* kept its version$"):
            self.publish()
        self.config["graphs"][1]["origin"] = "Renamed"
        self.write("one.ttl", RECORDS)
        with self.assertRaisesRegex(ReleaseError, "^one: changed .* kept its version$"):
            self.publish()
        self.assertEqual(self.snapshot()["active.json"], before)

    def renew(self, at: str, **versions: str) -> dict[str, dict]:
        for graph in self.config["graphs"]:
            graph.update(sourceAt=at, version=versions.get(graph["id"], graph["version"]))
        report = publish(self.save(), self.store, at, renew=True)
        self.assertEqual(verify(self.store) > 0, True)
        return by_id(report.manifest)

    def test_a_release_can_find_the_versions_itself(self) -> None:
        first = self.renew(AT)
        self.assertEqual({entry["version"] for entry in first.values()}, {"1", "1+1"})
        before = self.snapshot()
        # Read again later, and nothing is different. Its source calls it something else, though.
        self.assertEqual(self.renew(LATER, one="2"), first)
        self.assertEqual(self.snapshot(), before)

        self.write("one.ttl", RECORDS + MORE)
        second = self.renew(LATER, one="1")
        self.assertEqual([second[key]["version"] for key in ("one", "one-c")], ["1-2", "1-2+1"])
        self.assertEqual([second["one"][name] for name in ("sourceAt", "releasedAt")], [LATER] * 2)
        self.assertEqual(second["one"]["before"], first["one"])
        for key in ("words", "two", "two-c"):
            self.assertEqual(second[key], first[key])

        self.write("one.ttl", RECORDS)
        self.write("ontology.ttl", ONTOLOGY + ':Extra a rdfs:Class ; rdfs:label "Extra" .')
        third = self.renew("2027-02-01T09:00:00Z", words="3.0")
        self.assertEqual({key: third[key]["version"] for key in third}, {
            "words": "3.0", "one": "1-3", "one-c": "1-3+3.0", "two": "1", "two-c": "1+3.0"})
        self.assertEqual({**third["two"], "requires": first["two"]["requires"]}, first["two"])
        self.config["graphs"][2]["origin"] = "Renamed"
        self.assertEqual(self.renew(LATER, two="x" * 64)["two"]["version"], "x" * 64)
        for number in (2, 3):
            self.config["graphs"][2]["origin"] = f"Name {number}"
            self.assertEqual(self.renew(LATER)["two"]["version"], "x" * 56 + f"-{number}")

    def test_only_two_earlier_releases_and_their_files_stay(self) -> None:
        for n in range(1, 6):
            self.write("two.ttl", f':c a :Part ; rdfs:label "Gamma {n}" .')
            self.publish(two=str(n))
        self.assertEqual(len(self.store.live().previous), 2)
        files = self.snapshot()
        self.assertEqual(sum(name.startswith("manifests/") for name in files), 3)
        # Versions 5, 4 and 3, and version 2 because the oldest release names it as replaced.
        kept = [name for name in files if name.startswith("graphs/") and b"Gamma" in files[name]]
        self.assertEqual(len(kept), 4)

    def test_clean_up_leaves_foreign_files_alone(self) -> None:
        self.publish()
        (self.store.root / "graphs" / "README").write_text("mine")
        (self.store.root / "graphs" / ("0" * 64 + ".json")).write_text("unused")
        self.publish(two="2")
        self.assertIn("graphs/README", self.snapshot())
        self.assertNotIn(f"graphs/{'0' * 64}.json", self.snapshot())

    def test_a_failure_at_any_point_leaves_the_live_release(self) -> None:
        self.publish()
        before = self.snapshot()
        self.write("one.ttl", RECORDS + MORE)
        replaced = os.replace

        def fail_at(count: int) -> object:
            calls = iter(range(count))

            def replace(source: str, target: str) -> None:
                if next(calls, None) is None:
                    raise OSError
                replaced(source, target)

            return replace

        # Six files are written, then a manifest, then the pointer.
        for count in range(12):
            with patch("release.store.os.replace", fail_at(count)):
                with self.assertRaises(OSError):
                    self.publish(one="2")
            after = self.snapshot()
            self.assertEqual({name: after[name] for name in before}, before)
        self.publish(one="2")
        self.assertEqual(self.live()["one"]["version"], "2")

    def test_check_writes_nothing(self) -> None:
        report = check(self.save(), self.store, AT)
        self.assertFalse(self.store.root.exists())
        self.publish()
        self.assertEqual(self.store.live().current, report.name)
        before = self.snapshot()
        self.write("one.ttl", RECORDS + MORE)
        with self.assertRaisesRegex(ReleaseError, "kept its version"):
            check(self.save(), self.store, AT)
        self.assertEqual(self.snapshot(), before)


class HistoryTests(ReleaseCase):
    def setUp(self) -> None:
        super().setUp()
        self.names = []
        for n in range(1, 4):
            self.write("one.ttl", RECORDS + f':d a :Part ; rdfs:label "Delta {n}" .')
            self.publish(one=str(n))
            self.names.append(self.store.live().current)

    def test_rollback_goes_one_step_back_each_time(self) -> None:
        for n in (1, 0):
            rollback(self.store)
            active = self.store.live()
            self.assertEqual((active.current, active.previous),
                             (self.names[n], self.names[:n][::-1]))
        with self.assertRaisesRegex(ReleaseError, "no earlier release"):
            rollback(self.store)

    def test_rollback_refuses_a_damaged_release(self) -> None:
        entry = self.store.manifest(self.names[1])["graphs"][1]
        self.store.path("graphs", entry["sha256"]).write_bytes(b"{}")
        with self.assertRaisesRegex(ReleaseError, "SHA-256 differs from its name"):
            rollback(self.store)
        self.assertEqual(self.store.live().current, self.names[2])

    def test_forget_leaves_no_earlier_version(self) -> None:
        before = self.live()
        quarantine(self.store, "two")
        forget(self.store)
        active = self.store.live()
        self.assertEqual((active.previous, active.quarantined), ([], ["two", "two-c"]))
        self.assertEqual(self.live(), {
            key: {name: value for name, value in entry.items() if name != "before"}
            for key, entry in before.items()})
        files = self.snapshot()
        expected = {"active.json", f"manifests/{active.current}.json"}
        for entry in self.live().values():
            expected |= {f"graphs/{entry['sha256']}.json", f"rdf/{entry['rdf']}.nq"}
        self.assertEqual(set(files), expected)
        self.assertFalse([name for name, data in files.items()
                          if b"Delta 1" in data or b"Delta 2" in data])

    def test_forget_after_rollback_removes_the_release_left_behind(self) -> None:
        rollback(self.store)
        self.assertTrue([data for data in self.snapshot().values() if b"Delta 3" in data])
        forget(self.store)
        self.assertFalse([data for data in self.snapshot().values() if b"Delta 3" in data])
        self.assertEqual(self.live()["one"]["version"], "2")


class MarkTests(ReleaseCase):
    def test_late_includes_what_is_built_from_the_graph(self) -> None:
        self.publish()
        mark_late(self.store, "one")
        self.assertEqual(self.store.live().late, ["one", "one-c"])
        mark_late(self.store, "words")
        self.assertEqual(self.store.live().late, ["one", "one-c", "two", "two-c", "words"])
        mark_late(self.store, "words", clear=True)
        self.assertEqual(self.store.live().late, [])

    def test_clearing_one_source_keeps_what_another_late_source_marks(self) -> None:
        self.publish()
        for key in ("one", "two"):
            mark_late(self.store, key)
        mark_late(self.store, "one", clear=True)
        self.assertEqual(self.store.live().late, ["two", "two-c"])
        mark_late(self.store, "two-c", clear=True)
        self.assertEqual(self.store.live().late, ["two", "two-c"])

    def test_late_ends_with_a_new_version_of_that_graph_only(self) -> None:
        self.publish()
        mark_late(self.store, "one")
        self.publish(two="2")
        self.assertEqual(self.store.live().late, ["one", "one-c"])
        self.publish(one="2")
        self.assertEqual(self.store.live().late, [])
        mark_late(self.store, "words")
        self.publish(words="2")
        self.assertEqual(self.store.live().late, [])

    def test_quarantine_survives_publish_and_rollback_until_lifted(self) -> None:
        self.publish()
        quarantine(self.store, "one")
        marked = ["one", "one-c"]
        self.publish(one="2")
        self.assertEqual(self.store.live().quarantined, marked)
        rollback(self.store)
        self.assertEqual(self.store.live().quarantined, marked)
        # New conclusions from a quarantined graph start out quarantined.
        self.config["graphs"][1]["conclusions"]["id"] = "fresh"
        self.publish(one="3")
        self.assertEqual(self.store.live().quarantined, ["fresh", *marked])
        quarantine(self.store, "one", lift=True)
        self.assertEqual(self.store.live().quarantined, [])

    def test_marks_and_rollback_do_not_wait_for_a_build(self) -> None:
        self.publish()
        self.publish(one="2")
        put = self.store.put

        def during(action: Callable[[], None]) -> Callable:
            pending = [action]

            def write(folder: str, chunks: Iterable[bytes]) -> str:
                if pending:
                    pending.pop()()
                return put(folder, chunks)

            return write

        with patch.object(self.store, "put", during(lambda: quarantine(self.store, "one"))):
            self.publish(one="3")
        self.assertEqual(self.live()["one"]["version"], "3")
        self.assertEqual(self.store.live().quarantined, ["one", "one-c"])
        with patch.object(self.store, "put", during(lambda: rollback(self.store))):
            with self.assertRaisesRegex(ReleaseError, "went live during this build"):
                self.publish(one="4")
        self.assertEqual(self.live()["one"]["version"], "2")

    def test_unknown_graphs_are_refused(self) -> None:
        self.publish()
        for action in (mark_late, quarantine):
            with self.assertRaisesRegex(ReleaseError, "no released graph"):
                action(self.store, "none")
            with self.assertRaisesRegex(ReleaseError, "not marked"):
                action(self.store, "one", True)

    def test_a_graph_that_left_every_release_stays_quarantined(self) -> None:
        self.publish()
        quarantine(self.store, "two")
        del self.config["graphs"][2]
        self.publish()
        forget(self.store)
        self.assertEqual(self.store.live().quarantined, ["two", "two-c"])
        quarantine(self.store, "two", lift=True)
        self.assertNotIn("two", self.store.live().quarantined)


class CommandTests(ReleaseCase):
    def test_every_command(self) -> None:
        config = str(self.save())
        for arguments, expected in (
            (("check", config), "Nothing was activated."),
            (("publish", config), "This release is now live."),
            (("publish", config), "Nothing changed."),
            (("verify",), "Verified. 5 graph versions"),
            (("late", "one"), "Late: one, one-c"),
            (("late", "one", "--clear"), "Late: none"),
            (("quarantine", "one"), "Quarantined: one, one-c"),
            (("quarantine", "one", "--lift"), "Quarantined: none"),
            (("status",), "Live: test"),
            (("forget",), "Live: test"),
        ):
            code, output = self.command(*arguments)
            self.assertEqual(code, 0, output)
            self.assertIn(expected, output)
        code, output = self.command("rollback")
        self.assertEqual((code, output), (1, "Refused. active.json: there is no earlier release\n"))

    def test_commands_need_a_release(self) -> None:
        for name in ("status", "verify", "rollback", "forget"):
            code, output = self.command(name)
            self.assertEqual((code, "nothing has been published here" in output), (1, True))

    def test_the_summary_counts_what_was_left_out(self) -> None:
        self.write("ontology.ttl", ONTOLOGY + """
            <https://example.org/t> a owl:Ontology ; rdfs:label "Words" .
            :holds a owl:TransitiveProperty ; rdfs:domain [ a owl:Restriction ] .""")
        code, output = self.command("check", str(self.save()))
        self.assertIn("left out 5 statements", output)
        self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
