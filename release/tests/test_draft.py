"""Files that nobody prepared for Procyon: what becomes of them, and what is said about the rest."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from release.__main__ import main
from release.draft import draft
from release.errors import ReleaseError
from release.publish import publish
from release.store import Store
from release.tests.support import AT, GraphView, by_id
from release.verify import verify

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "immunology.ttl"
PREFIXES = """
@prefix : <https://example.org/lab#> .
@prefix dcterms: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix obo: <http://purl.obolibrary.org/obo/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
"""
LAB = """
<https://example.org/lab> a owl:Ontology ; dcterms:title "Example lab"@en ; owl:versionInfo "2.1" .
:Cell a owl:Class ; rdfs:label "Cell"@en , "Zelle"@de ; rdfs:comment "A cell." .
:TCell a owl:Class ; rdfs:subClassOf :Cell ; rdfs:label "T cell" ; owl:disjointWith :Marker .
:Marker a owl:Class ; rdfs:label "Marker" .
:carries a owl:ObjectProperty ; rdfs:domain :Cell ; rdfs:range :Marker ; rdfs:label "Carries" .
:size a owl:DatatypeProperty ; rdfs:range xsd:decimal .
:t1 a owl:NamedIndividual , :TCell ; rdfs:label "Cell one" ; :carries :cd3 ; :size 7.5 .
:cd3 a owl:NamedIndividual , :Marker ; rdfs:label "CD3" .
"""


class Together:
    """Several record graphs as if they were one, for tests that don't care which file it was."""

    def __init__(self, views: list[GraphView]) -> None:
        self.raw = views[0].raw
        self.facts = [fact for view in views for fact in view.facts]
        self.values = [value for view in views for value in view.values]
        self.notes = [note for view in views for note in view.notes]
        self.labels = {key: label for view in views for key, label in view.labels.items()}
        self.types = {key: next((view.types[key] for view in views if view.types.get(key)), None)
                      for key in self.labels}


class DraftCase(unittest.TestCase):
    def setUp(self) -> None:
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.rounds = 0

    def file(self, text: str, name: str = "my.ttl") -> Path:
        path = self.folder / name
        path.write_text(text if name != "my.ttl" else PREFIXES + text, encoding="utf-8")
        return path

    def open(self, *files: Path | str, show: str | None = None,
             policy: Path | None = None) -> tuple[GraphView, Together, str]:
        """Definitions, records and the report. Whatever Draft makes must pass every check.

        `self.sources` has the graph of each file with records.
        """
        self.rounds += 1
        into = self.folder / f"draft-{self.rounds}"
        paths = [file if isinstance(file, Path) else self.file(file) for file in files]
        self.about, lines = draft(paths, into, show, policy)
        store = Store(into / "releases")
        self.entries = by_id(publish(into / "release.json", store, AT).manifest)
        verify(store)
        self.calculated = GraphView(store, self.entries["calculated"])
        self.sources = {key: GraphView(store, entry) for key, entry in self.entries.items()
                        if entry["role"] == "records"}
        return (GraphView(store, self.entries["definitions"]),
                Together(list(self.sources.values())), "\n".join(lines))

    def texts(self, graph: GraphView, key: str, predicate: str) -> list[str]:
        return [value for s, p, value, *_ in graph.values if (s, p) == (key, predicate)]


class InstanceTests(DraftCase):
    def test_an_export_of_an_editor_opens_as_it_is(self) -> None:
        definitions, records, report = self.open(LAB)
        self.assertEqual(records.labels, {"t1": "Cell one", "cd3": "CD3"})
        self.assertEqual(records.types, {"t1": "TCell", "cd3": "Marker"})
        self.assertIn(("t1", "carries", "cd3"), records.facts)
        self.assertEqual(self.texts(records, "t1", "size"), ["7.5"])
        self.assertIn(("TCell", "rdfs_subClassOf", "Cell"), definitions.facts)
        self.assertEqual(definitions.labels["Cell"], "Cell")
        self.assertEqual(definitions.labels["size"], "Size")
        self.assertEqual((self.about["title"], self.entries["my"]["version"]),
                         ("Example lab", "2.1"))
        self.assertIn(self.about["start"], records.labels)
        self.assertIn("3 classes, 2 relationships and attributes and 2 instances", report)
        self.assertIn("further names and texts", report)

    def test_one_name_is_shown_and_the_others_are_kept(self) -> None:
        _, records, _ = self.open(LAB + """
            :t2 a :TCell ; rdfs:label "Zelle zwei"@de , "Cell two"@en ; skos:altLabel "Second"@en .
            :t3 a :TCell ; rdfs:label "Label" ; skos:prefLabel "Preferred" .
            :t4 a :TCell ; rdfs:label "Cellule"@fr , "Zelle"@de .
            :t5 a :TCell ; foaf:name "Friendly" .
            :t_6 a :TCell .""")
        self.assertEqual([records.labels[f"t{i}"] for i in range(2, 6)],
                         ["Cell two", "Preferred", "Zelle", "Friendly"])
        self.assertEqual(sorted(self.texts(records, "t2", "skos_altLabel")),
                         ["Second", "Zelle zwei"])
        self.assertEqual(self.texts(records, "t3", "skos_altLabel"), ["Label"])
        self.assertEqual(records.labels["t_6"], "t 6")
        self.assertEqual([key for key, _, _ in records.notes], ["t_6"])

    def test_codes_and_texts_of_biological_ontologies(self) -> None:
        _, records, _ = self.open(LAB + """
            :t2 a :TCell ; rdfs:label "Two" ; dcterms:identifier 17 , "B-17" ;
                obo:IAO_0000115 "The definition." ; rdfs:comment "A remark." .
            obo:XX_0000042 a :TCell ; rdfs:label "Three" .""")
        codes = {records.raw["terms"][int(i)]: text for i, text in records.raw["codes"].items()}
        texts = {records.raw["terms"][int(i)]: text
                 for i, text in records.raw["descriptions"].items()}
        self.assertEqual((codes["t2"], codes["XX_0000042"]), ("17", "XX:0000042"))
        self.assertEqual(texts["t2"], "The definition.")
        self.assertEqual(self.texts(records, "t2", "skos_altLabel"), ["B-17"])
        self.assertIn("A remark.", [value for _, _, value, *_ in records.values])

    def test_what_nobody_declared_is_defined_from_how_it_is_used(self) -> None:
        definitions, records, _ = self.open("""
            :a a :HelperTCell ; :hasTargetCell :b ; :mRNALevel 3 .
            :b rdfs:label "Beta" .""")
        self.assertEqual({key: definitions.labels[key]
                          for key in ("HelperTCell", "hasTargetCell", "mRNALevel")},
                         {"HelperTCell": "Helper T cell", "hasTargetCell": "Has target cell",
                          "mRNALevel": "mRNA level"})
        self.assertEqual(records.types, {"a": "HelperTCell", "b": None})

    def test_names_from_identifiers_keep_the_names_of_molecules_whole(self) -> None:
        names = {"hasCountryOfOrigin": "Has country of origin", "IgG1Isotype": "IgG1 isotype",
                 "CD4PositiveTCell": "CD4 positive T cell", "hasMyD88Level": "Has MyD88 level",
                 "IFNgammaResponse": "IFNgamma response", "bindsIgG": "Binds IgG",
                 "TNFalpha": "TNFalpha", "IL2Ralpha": "IL2Ralpha"}
        definitions, _, _ = self.open(" ".join(f":a a :{name} ." for name in names))
        self.assertEqual({key: definitions.labels[key] for key in names}, names)

    def test_a_source_without_any_names_is_reported_once(self) -> None:
        _, records, report = self.open(":oak_1 a :Tree ; :near :oak_2 . :oak_2 a :Tree .")
        self.assertEqual(sorted(records.labels.values()), ["oak 1", "oak 2"])
        self.assertEqual(records.notes, [])
        self.assertIn("2 records without a name in the source got one from the address.", report)

    def test_links_to_things_that_no_file_describes(self) -> None:
        _, records, _ = self.open(LAB + """
            :t1 :carries <https://example.org/other/cd4> ; rdfs:seeAlso <https://example.org/page> ;
                :near :t9 ; skos:exactMatch <https://example.org/other/cell-1> .""")
        self.assertEqual({records.labels[o] for s, _, o in records.facts if s == "t1"
                          and o in records.labels}, {"CD3", "cd4", "t9", "cell-1"})
        self.assertEqual(len(records.notes), 3)
        self.assertIn("https://example.org/page", [value for _, _, value, *_ in records.values])

    def test_a_class_that_a_record_links_to_is_on_the_graph_too(self) -> None:
        definitions, records, _ = self.open(LAB + """
            obo:XX_1 a owl:Class ; rdfs:label "Helper" ; rdfs:subClassOf obo:XX_2 .
            obo:XX_2 a owl:Class ; rdfs:label "Lymphocyte" ; rdfs:subClassOf owl:Thing .
            :sample a :Sample ; rdfs:label "Sample" ; :hasCellType obo:XX_1 ;
                a [ a owl:Restriction ; owl:onProperty :near ; owl:someValuesFrom obo:XX_2 ] .""")
        self.assertIn(("sample", "hasCellType", "XX_1"), records.facts)
        self.assertIn(("sample", "near", "XX_2"), records.facts)
        self.assertEqual([definitions.labels[p] for s, p, o in records.facts
                          if (s, o) == ("XX_1", "XX_2")], ["Kind of"])
        self.assertEqual(records.types["sample"], "Sample")
        self.assertEqual(definitions.labels[records.types["XX_1"]], "Class")

    def test_blank_nodes_that_stand_for_things_get_a_name(self) -> None:
        _, records, report = self.open(LAB + """
            :t1 :measured [ a :Measurement ; :value 3 ] , [ a :Measurement ; :value 4 ] ;
                :order ( :t1 :cd3 ) .""")
        found = [o for s, p, o in records.facts if (s, p) == ("t1", "measured")]
        self.assertEqual({records.labels[key] for key in found},
                         {"Measurement 1", "Measurement 2"})
        self.assertIn("1 lists and other parts without a name", report)

    def test_owl_goes_on_to_release_which_decides_what_it_can_use(self) -> None:
        self.open(LAB + """
            :Helper a owl:Class ; rdfs:label "Helper" ; owl:equivalentClass [ a owl:Class ;
                owl:intersectionOf ( :TCell [ a owl:Restriction ; owl:onProperty :carries ;
                    owl:hasValue :cd3 ] ) ] .
            :carries a owl:TransitiveProperty . [] a owl:AllDisjointClasses ;
                owl:members ( :Cell :Marker ) .""")
        turtle = (self.folder / "draft-1" / "ontology.ttl").read_text(encoding="utf-8")
        for part in ("owl:hasValue", "owl:TransitiveProperty", "owl:AllDisjointClasses",
                     "owl:disjointWith", "rdf:rest"):
            self.assertIn(part, turtle)

    def test_axioms_about_records_and_rules_go_on_too(self) -> None:
        definitions, records, _ = self.open(LAB + """
            @prefix swrl: <http://www.w3.org/2003/11/swrl#> .
            :t2 a :TCell ; rdfs:label "Cell two" ; owl:differentFrom :t1 .
            <urn:swrl:var#x> a swrl:Variable . <urn:swrl:var#y> a swrl:Variable .
            [] a swrl:Imp ; rdfs:label "Carrying shows a cell" ; swrl:body ( [
                a swrl:IndividualPropertyAtom ; swrl:propertyPredicate :carries ;
                swrl:argument1 <urn:swrl:var#x> ; swrl:argument2 <urn:swrl:var#y> ] ) ;
                swrl:head ( [ a swrl:ClassAtom ; swrl:classPredicate :TCell ;
                    swrl:argument1 <urn:swrl:var#x> ] ) .
            [] a owl:NegativePropertyAssertion ; owl:sourceIndividual :t1 ;
                owl:assertionProperty :carries ; owl:targetIndividual :cd3 .""")
        self.assertEqual(set(records.labels), {"t1", "t2", "cd3"})
        self.assertIn(("t2", "owl_differentFrom", "t1"), records.facts)
        self.assertIn("Carrying shows a cell", definitions.labels.values())
        self.assertEqual([text for *_, text in self.calculated.notes], [
            "“Cell one → Carries → CD3” can't be true. It can't be that Cell one carries CD3."])

    def test_a_rule_with_an_address_is_no_record(self) -> None:
        """The way older editors write rules."""
        swrl = "http://www.w3.org/2003/11/swrl"
        definitions, records, report = self.open(LAB + f"""
            @prefix swrl: <{swrl}#> .
            :size-rule a swrl:Imp ; rdfs:label "Large cell" ; swrl:body (
                [ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate :size ;
                    swrl:argument1 :var-x ; swrl:argument2 :var-s ]
                [ a swrl:BuiltinAtom ; swrl:builtin <{swrl}b#greaterThan> ;
                    swrl:arguments ( :var-s 7 ) ] ) ;
                swrl:head ( [ a swrl:ClassAtom ; swrl:classPredicate :Marker ;
                    swrl:argument1 :var-x ] ) .
            :var-x a swrl:Variable . :var-s a swrl:Variable . :mine a swrl:Builtin .
            :apart a owl:AllDisjointClasses ; owl:members ( :Cell :Marker ) .""")
        self.assertEqual(set(records.labels), {"t1", "cd3"})
        self.assertIn("Large cell", definitions.labels.values())
        self.assertIn(("t1", "rdf_type", "Marker"), self.calculated.facts)
        self.assertTrue(any(text.endswith("Nothing is both a Cell and a Marker.")
                            for *_, text in self.calculated.notes))
        self.assertIn("and 2 instances", report)

    def test_own_rules_go_with_the_file(self) -> None:
        rules = self.file("""PREFIX : <https://example.org/lab#>
            RULE "Large cell" "A cell of more than 7 is a T cell."
            IF { ?cell :size ?size . FILTER(?size > 7) } THEN { ?cell a :TCell }""", "my.rules")
        self.open(LAB + ':t2 a :Cell ; rdfs:label "Cell two" ; :size 8 .', rules)
        self.assertIn(("t2", "rdf_type", "TCell"), self.calculated.facts)
        with self.assertRaisesRegex(ReleaseError, "^my.rules: put all your rules into one file$"):
            self.open(LAB, rules, rules)
        self.file("RULE canary", "my.rules")
        with self.assertRaisesRegex(ReleaseError, "^my.rules line 1: expected the name of"):
            self.open(LAB, rules)

    def test_too_many_classes_are_cut_down_to_those_in_use(self) -> None:
        more = "".join(f':C{i} a owl:Class ; rdfs:label "C{i}" ; rdfs:subClassOf :Cell .'
                       for i in range(20))
        with patch("release.draft.MOST_CLASSES", 5):
            definitions, records, report = self.open(LAB + more, show="instances")
        self.assertEqual({"Cell", "TCell", "Marker"} - definitions.labels.keys(), set())
        self.assertNotIn("C3", definitions.labels)
        self.assertEqual(records.types["t1"], "TCell")
        self.assertIn("20 classes that few or none of the instances belong to", report)

    def test_classes_that_are_used_as_often_are_cut_down_the_same_way_every_time(self) -> None:
        more = "".join(f':C{i} a owl:Class ; rdfs:label "C{i}" . :i{i} a :C{i} ; rdfs:label "One {i}" .'
                       for i in range(9))
        with patch("release.draft.MOST_CLASSES", 7):
            definitions, _, _ = self.open(LAB + more, show="instances")
        kept = [name for name in sorted(definitions.labels) if name[1:].isdigit()]
        self.assertIn(len(kept), range(2, 8))
        self.assertEqual(kept, [f"C{i}" for i in range(len(kept))])


class ClassTests(DraftCase):
    TERMS = """
        obo:XX_1 a owl:Class ; rdfs:label "cell" ; <http://www.geneontology.org/formats/oboInOwl#hasExactSynonym> "unit" .
        obo:XX_2 a owl:Class ; rdfs:label "T cell" ; rdfs:subClassOf obo:XX_1 ,
            [ a owl:Restriction ; owl:onProperty obo:part_of ; owl:someValuesFrom obo:YY_1 ] ,
            [ a owl:Restriction ; owl:onProperty obo:part_of ; owl:allValuesFrom obo:YY_1 ] .
        obo:XX_3 a owl:Class ; rdfs:label "killer T cell" ; owl:equivalentClass [
            owl:intersectionOf ( obo:XX_2 [ a owl:Restriction ; owl:onProperty obo:does ;
                owl:minQualifiedCardinality 1 ; owl:onClass obo:YY_2 ] ) ] .
        obo:XX_9 a owl:Class ; rdfs:label "obsolete cell" ; owl:deprecated true .
        obo:YY_1 a owl:Class ; rdfs:label "immune system" .
        obo:YY_2 a owl:Class ; rdfs:label "killing" .
        obo:part_of a owl:ObjectProperty ; rdfs:label "part of" ; rdfs:range obo:YY_1 .
        obo:unused a owl:ObjectProperty ; rdfs:label "unused" ."""

    def test_without_instances_the_classes_are_the_records(self) -> None:
        definitions, records, report = self.open(self.TERMS)
        self.assertEqual({records.labels[key]: definitions.labels[kind]
                          for key, kind in records.types.items()},
                         {"cell": "XX", "T cell": "XX", "killer T cell": "XX",
                          "immune system": "YY", "killing": "YY"})
        links = {(records.labels[s], definitions.labels[p], records.labels[o])
                 for s, p, o in records.facts if p != "rdf_type"}
        self.assertEqual(links, {("T cell", "Kind of", "cell"),
                                 ("T cell", "part of", "immune system"),
                                 ("killer T cell", "Kind of", "T cell"),
                                 ("killer T cell", "Does", "killing")})
        self.assertEqual(self.texts(records, "XX_1", "skos_altLabel"), ["unit"])
        self.assertNotIn("unused", definitions.labels.values())
        self.assertIn("1 terms that the source marks as obsolete", report)
        self.assertIn("Showing the classes.", report)

    def test_rules_about_instances_are_counted_where_classes_are_shown(self) -> None:
        left = "OWL statements that a graph of records can't show"
        self.assertIn(f" 1 {left}", self.open(self.TERMS)[2])
        self.assertIn(f" 3 {left}", self.open(self.TERMS + """
            [] a owl:AllDisjointClasses ; owl:members ( obo:XX_1 obo:YY_1 ) .
            :rule a <http://www.w3.org/2003/11/swrl#Imp> .""")[2])

    def test_a_few_instances_dont_hide_the_classes(self) -> None:
        many = "".join(f':C{i} a owl:Class ; rdfs:label "C{i}" .' for i in range(30))
        author = ':author a foaf:Person ; rdfs:label "Author" .'
        _, records, report = self.open(many + author)
        self.assertEqual(len(records.labels), 30 + 1)
        self.assertIn("To see the instances instead, add: --show instances", report)
        _, records, report = self.open(many + author, show="instances")
        self.assertEqual(set(records.labels), {"author"})
        self.assertIn("Showing the instances.", report)
        self.assertNotIn("To see", report)

    def test_a_skos_vocabulary_keeps_its_own_words(self) -> None:
        definitions, records, _ = self.open("""
            :v a skos:ConceptScheme ; rdfs:label "Vocabulary" .
            :a a skos:Concept ; skos:prefLabel "Wide" ; skos:inScheme :v .
            :b a skos:Concept ; skos:prefLabel "Narrow" ; skos:broader :a ; skos:notation "7" .""")
        self.assertEqual({records.types["a"], records.types["b"]}, {"Concept"})
        self.assertEqual(definitions.labels["broader"], "Broader")
        self.assertIn(("b", "broader", "a"), records.facts)


class SafetyTests(DraftCase):
    CANARY = "canary"

    def refused(self, *arguments: str) -> str:
        output = StringIO()
        with (patch("sys.argv", ["release", "draft", *arguments, "--into",
                                 str(self.folder / "refused")]),
              redirect_stdout(output), redirect_stderr(output)):
            self.assertEqual(main(), 1, output.getvalue())
        self.assertNotIn(self.CANARY, output.getvalue())
        self.assertFalse((self.folder / "refused" / "release.json").exists())
        return output.getvalue()

    def test_text_that_could_be_a_sequence_is_left_out_and_counted(self) -> None:
        # To the rule, an ordinary word in capitals looks the same.
        text = LAB + """:t2 a :TCell ; rdfs:label "PATIENTS" ; :size 1 .
            :PATIENTS a :TCell ; rdfs:label "Gone" . :t1 :near :PATIENTS ."""
        _, records, report = self.open(text)
        self.assertEqual(records.labels["t2"], "t2")
        self.assertNotIn("Gone", records.labels.values())
        self.assertIn("4 statements that the policy prohibits, such as sequences", report)
        own = self.folder / "own.json"
        own.write_text(json.dumps({"v": 1, "prohibited": {
            "predicates": ["https://example.org/lab#size"], "patterns": ["Gone"]}}))
        definitions, records, report = self.open(text, policy=own)
        self.assertEqual(records.labels["t2"], "PATIENTS")
        self.assertNotIn("size", definitions.labels)

    def test_nothing_from_the_data_is_printed(self) -> None:
        path = self.file(LAB.replace("Example lab", self.CANARY).replace("Cell one", self.CANARY))
        output = StringIO()
        with (patch("sys.argv", ["release", "draft", str(path), "--into", str(self.folder / "x"),
                                 "--to", str(self.folder / "y")]),
              redirect_stdout(output), redirect_stderr(output)):
            self.assertEqual(main(), 0, output.getvalue())
        self.assertIn("Ready: 2 records", output.getvalue())
        self.assertNotIn(self.CANARY, output.getvalue())
        self.assertEqual(json.loads((self.folder / "x/open.json").read_text())["title"],
                         self.CANARY)

    def test_the_same_files_can_be_opened_again_and_again(self) -> None:
        """Every night into the same releases, which only grow when something is different."""
        store = Store(self.folder / "releases")

        def again(text: str) -> tuple[str, dict]:
            self.rounds += 1
            output = StringIO()
            with (patch("sys.argv", ["release", "draft", str(self.file(text)), "--into",
                                     str(self.folder / f"night-{self.rounds}"), "--to",
                                     str(store.root)]), redirect_stdout(output),
                  patch("release.draft.datetime") as clock):
                clock.now.return_value = datetime(2026, 12, self.rounds, tzinfo=timezone.utc)
                self.assertEqual(main(), 0, output.getvalue())
            return output.getvalue(), by_id(store.manifest(store.live().current))

        said, first = again(LAB)
        self.assertNotIn("Nothing changed", said)
        name = store.live().current
        said, second = again(LAB)
        self.assertIn("Nothing changed", said)
        self.assertEqual((second, store.live().current), (first, name))
        said, third = again(LAB.replace("7.5", "8.5"))
        self.assertNotIn("Nothing changed", said)
        self.assertEqual({key: third[key]["version"] for key in third}, {
            "definitions": "2.1", "my": "2.1-2", "calculated": "2.1-2+2.1"})
        self.assertEqual(third["definitions"], first["definitions"])
        _, fourth = again(LAB.replace('"2.1"', '"2.2"').replace("7.5", "9.5"))
        self.assertEqual(fourth["my"]["version"], "2.2")

    def test_very_long_texts_are_shortened_and_that_is_said(self) -> None:
        _, records, report = self.open(LAB + f':t1 rdfs:comment "{"long " * 2000}" .')
        [text] = records.raw["descriptions"].values()
        self.assertTrue(len(text) < 4096 and text.endswith("…"))
        self.assertIn("1 ends of very long texts", report)

    def test_a_folder_with_something_in_it_is_left_alone(self) -> None:
        self.open(LAB)
        with self.assertRaisesRegex(ReleaseError, "draft-1: this folder isn't empty"):
            draft([self.file(LAB)], self.folder / "draft-1")

    def test_nothing_to_show(self) -> None:
        self.assertIn("no classes and no instances",
                      self.refused(str(self.file(":p a rdf:Property ."))))
        self.assertIn("holds no statements", self.refused(str(self.file(""))))
        self.assertIn("There are no instances to show", self.refused(
            str(self.file(":C a owl:Class .")), "--show", "instances"))


class FormatTests(SafetyTests):
    XML = ('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" '
           'xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#" xmlns:e="https://example.org/lab#">'
           '<e:Cell rdf:about="#one"><rdfs:label>One &name;</rdfs:label></e:Cell></rdf:RDF>')

    def test_common_formats_are_recognised_by_what_is_in_them(self) -> None:
        entity = '<?xml version="1.0"?><!DOCTYPE rdf:RDF [<!ENTITY name "cell">]>'
        json_ld = json.dumps({"@context": {"label": "http://www.w3.org/2000/01/rdf-schema#label"},
                              "@id": "https://example.org/lab#one", "label": "One cell",
                              "@type": "https://example.org/lab#Cell"})
        turtle = PREFIXES + ':one a :Cell ; rdfs:label "One cell" .'
        for name, text in (("a.owl", entity + self.XML), ("a.rdf", entity + self.XML),
                           ("a.jsonld", json_ld), ("b.owl", turtle), ("b.txt", turtle)):
            with self.subTest(name):
                _, records, _ = self.open(self.file(text, name))
                self.assertEqual(list(records.labels.values()), ["One cell"])

    def test_files_of_other_kinds_get_advice(self) -> None:
        nested = '<!DOCTYPE rdf:RDF [<!ENTITY a "canary"><!ENTITY name "&a;&a;">]>' + self.XML
        for name, text, advice in (
                ("a.owx", '<?xml version="1.0"?><!-- <canary> --><Ontology xmlns="x">', "OWL/XML"),
                ("a.owl", "Prefix(:=<https://example.org/canary>)", "OWL functional syntax"),
                ("a.omn", "Prefix: : <https://example.org/canary>", "OWL Manchester syntax"),
                ("a.obo", "format-version: 1.2\ncanary", "the OBO format"),
                ("a.ttl", "<!doctype html><html>canary", "a web page"),
                ("a.owl", nested, "XML entities that use other entities"),
                ("a.ttl", ":canary", "not valid Turtle at line 1"),
                ("a.jsonld", '{"@context": "https://example.org/canary", "@id": "x:y"}',
                 "Procyon downloads nothing")):
            with self.subTest(name + advice):
                self.assertIn(advice, self.refused(str(self.file(text, name))))
        (self.folder / "a.gz").write_bytes(b"\x1f\x8b\x08")
        self.assertIn("compressed", self.refused(str(self.folder / "a.gz")))
        self.assertIn("cannot be read", self.refused(str(self.folder / "none.ttl")))

    def test_imports_are_named_as_missing_and_never_fetched(self) -> None:
        with patch("socket.socket", side_effect=AssertionError("went online")):
            _, _, report = self.open(LAB + """<https://example.org/lab>
                owl:imports <https://example.org/a> , <https://example.org/b> .""")
        self.assertIn("It asks for 2 other ontologies (owl:imports)", report)

    def test_what_release_wrote_can_be_opened_again(self) -> None:
        self.open(LAB)
        released = [self.folder / f"draft-1/releases/rdf/{entry['rdf']}.nq"
                    for entry in self.entries.values()]
        _, records, report = self.open(*released)
        self.assertEqual(records.labels, {"t1": "Cell one", "cd3": "CD3"})
        self.assertIn("statements from an earlier calculation by Procyon", report)


class SeveralFilesTests(DraftCase):
    """Each file with records is a source of its own, and conclusions rest on all of them."""

    CELLS = """
        <https://example.org/cells> a owl:Ontology ; rdfs:label "Cells" ; owl:versionInfo "7" .
        :naive a :TCell ; rdfs:label "Naive T cell" ; :carries :cd3 .
        :cd3 a :Marker ; rdfs:label "CD3 molecule" ; rdfs:comment "Part of the receptor." .
    """

    def several(self, **files: str) -> tuple[GraphView, Together, str]:
        return self.open(*(self.file(PREFIXES + text, f"{name}.ttl")
                           for name, text in files.items()))

    def origins(self) -> dict[str, tuple[str, str]]:
        return {key: (self.entries[key]["origin"], self.entries[key]["version"])
                for key in self.sources}

    def test_each_file_with_records_is_a_source(self) -> None:
        words = ':Extra a owl:Class ; rdfs:label "Extra" ; rdfs:subClassOf :Cell .'
        definitions, _, report = self.several(lab=LAB, words=words, cells=self.CELLS)
        self.assertEqual(self.origins(), {"lab": ("Example lab", "2.1"), "cells": ("Cells", "7")})
        self.assertIn("Extra", definitions.labels)
        self.assertEqual(self.about["title"], "Example lab and 1 more")
        self.assertIn("from 3 files", report)
        joint = self.entries["calculated"]
        self.assertEqual([need["id"] for need in joint["requires"]],
                         ["cells", "lab", "definitions"])
        self.assertEqual(joint["version"], "7+2.1+2.1")
        self.assertIn(("naive", "rdf_type", "Cell"), self.calculated.facts)

    def test_what_two_files_say_about_one_record_keeps_its_source(self) -> None:
        self.several(lab=LAB + ':cd3 rdfs:comment "In our fridge." ; :size 1 .', cells=self.CELLS)
        lab, cells = self.sources["lab"], self.sources["cells"]
        self.assertEqual((lab.labels["cd3"], cells.labels["cd3"]), ("CD3", "CD3"))
        self.assertEqual(lab.values, [("cd3", "size", "1", "integer", ""),
                                      ("t1", "size", "7.5", "decimal", "")])
        self.assertEqual(cells.values, [
            ("cd3", "note", "Part of the receptor.", "", ""),
            ("cd3", "skos_altLabel", "CD3 molecule", "", "")])
        self.assertEqual((list(lab.raw["descriptions"].values()), cells.raw["descriptions"]),
                         (["In our fridge."], {}))
        self.assertIn(("cd3", "rdf_type", "Marker"), lab.facts)
        self.assertIn(("cd3", "rdf_type", "Marker"), cells.facts)

    def test_a_link_can_lead_to_what_only_another_file_describes(self) -> None:
        self.several(cells=self.CELLS, lab=""":s1 a :Sample ; rdfs:label "Sample 1" ;
            :holds :naive , :nobody . :holds a owl:ObjectProperty .""")
        lab = self.sources["lab"]
        self.assertEqual(lab.labels, {"naive": "Naive T cell", "nobody": "nobody",
                                      "s1": "Sample 1"})
        self.assertIn(("s1", "holds", "naive"), lab.facts)
        self.assertEqual({fact[0] for fact in lab.facts}, {"s1"})
        # Only what nobody describes has a note about that.
        self.assertEqual([record for record, *_ in lab.notes], ["nobody"])
        self.assertEqual(self.sources["cells"].notes, [])

    def test_blank_nodes_stay_apart(self) -> None:
        _, records, _ = self.several(
            one=':a :has _:x . _:x a :Part ; rdfs:label "One" .',
            two=':b :has _:x . _:x a :Part ; rdfs:label "Two" . :c :has [ a :Part ] .')
        self.assertEqual({(s, records.labels[o]) for s, p, o in records.facts if p == "has"},
                         {("a", "One"), ("b", "Two"), ("c", "Part 2")})

    def test_a_change_in_one_file_leaves_the_others_as_they_are(self) -> None:
        store = Store(self.folder / "releases")

        def again(first: str) -> dict:
            self.rounds += 1
            into = self.folder / f"again-{self.rounds}"
            draft([self.file(PREFIXES + first, "one.ttl"), self.file(
                PREFIXES + ':b a :Whole ; :has [ a :Part ; rdfs:label "Two" ] .', "two.ttl")], into)
            publish(into / "release.json", store, f"2026-12-0{self.rounds}T09:00:00Z", renew=True)
            return by_id(store.manifest(store.live().current))

        before = again(':a a :Whole ; :has [ a :Part ; rdfs:label "One" ] .')
        after = again(':a a :Whole ; :has [ a :Part ] , [ a :Part ; rdfs:label "One" ] .')
        self.assertEqual({key for key in after if after[key] != before[key]}, {"one", "calculated"})
        self.assertEqual(after["calculated"]["version"], "1-2+1+1")

    def test_names_that_occur_twice(self) -> None:
        for folder in ("a", "b"):
            (self.folder / folder).mkdir()
            (self.folder / folder / "Definitions.ttl").write_text(
                PREFIXES + f":{folder} a :Thing .", encoding="utf-8")
        long = PREFIXES + ":x a :Thing . <https://example.org/x> a owl:Ontology ; rdfs:label " + (
            '"Genes, and everything else that anyone could want to know about" .')
        self.open(self.folder / "a/Definitions.ttl", self.folder / "b/Definitions.ttl",
                  self.file(long, "wörter & more.ttl"))
        self.assertEqual({key: origin for key, (origin, _) in self.origins().items()}, {
            "Definitions-2": "Definitions", "Definitions-3": "Definitions 2",
            "w-rter-more": "Genes, and everything else that anyone could want to kno…"})
        # One name that only starts like another is no reason for a number.
        self.several(**{name: f":{name} a :Thing ." for name in ("lab_data", "lab", "LAB_2")})
        self.assertEqual(sorted(origin for origin, _ in self.origins().values()),
                         ["LAB_2", "lab", "lab_data"])

    def test_very_many_files_are_brought_together(self) -> None:
        _, records, report = self.several(**{
            f"table{i:02}": f':r{i} a :Row ; :near :r{i + 1} .' for i in range(24)})
        self.assertEqual(len(self.sources), 20)
        self.assertEqual(self.origins()["more"], ("5 more files", "1"))
        self.assertEqual(self.sources["more"].labels.keys(), {f"r{i}" for i in range(19, 25)})
        self.assertEqual(len(records.labels), 25)
        self.assertIn("24 files have records. The last 5 of them are shown as one source.", report)
        self.assertEqual(self.about["title"], "table00 and 23 more")

    def test_two_ontologies_of_classes(self) -> None:
        self.several(one=ClassTests.TERMS, two="""
            obo:XX_2 a owl:Class ; rdfs:subClassOf obo:YY_2 . obo:ZZ_1 a owl:Class ;
                rdfs:label "tissue" ; rdfs:subClassOf obo:XX_1 , obo:WW_1 .""")
        one, two = self.sources["one"], self.sources["two"]
        self.assertIn(("XX_2", "rdf_type", one.types["XX_2"]), one.facts)
        self.assertIn(("XX_2", "broader", "YY_2"), two.facts)
        self.assertNotIn(("XX_2", "broader", "YY_2"), one.facts)
        self.assertEqual(two.labels, {"WW_1": "WW:1", "XX_1": "cell", "XX_2": "T cell",
                                      "YY_2": "killing", "ZZ_1": "tissue"})
        # Nobody describes this one, but the second file mentions it, so it is a record there.
        self.assertIsNotNone(two.types["WW_1"])
        self.assertIsNone(two.types["XX_1"])
        self.assertEqual([record for record, *_ in two.notes], ["WW_1"])
        self.assertNotIn("WW_1", one.labels)


class ExampleTests(DraftCase):
    def test_the_immunology_example(self) -> None:
        definitions, records, report = self.open(EXAMPLE)
        self.assertNotIn("Left out", report)
        self.assertEqual(self.about["title"], "Immunology, a teaching example")
        self.assertEqual(len(records.labels), 87)
        self.assertIn(("Th1Cell", "secretes", "IFNG"), records.facts)
        self.assertIn("Killer T cell", self.texts(records, "CytotoxicTCell", "skos_altLabel"))
        # Nobody says what this one is. That it is a surface molecule follows from a link to it.
        self.assertIsNone(records.types["FceRI"])
        self.assertIn(("FceRI", "rdf_type", "SurfaceMolecule"), self.calculated.facts)
        self.assertIn(("IL2", "actsOn", "NKCell"), self.calculated.facts)
        rules = {definitions.raw["descriptions"][str(i)] for i, kind in enumerate(
            definitions.raw["categories"]) if kind == "rule"}
        for sentence in (
                "Whatever is a T cell and expresses CD4 is a CD4 T cell.",
                "Whatever is a Cell type and has function Antigen presentation is an "
                "Antigen-presenting cell.",
                "If A secretes B and B activates C, then A influences C."):
            self.assertIn(sentence, rules)
        self.assertEqual(self.calculated.notes, [])


if __name__ == "__main__":
    unittest.main()
