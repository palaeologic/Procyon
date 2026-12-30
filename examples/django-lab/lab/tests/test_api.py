from django.test import TestCase

from lab.example import load
from lab.models import Antibody, Marker, Staining


class API(TestCase):
    @classmethod
    def setUpTestData(cls) -> None:
        load()

    def ask(self, query: str, **variables: object) -> dict:
        response = self.client.post(
            "/graphql", {"query": query, "variables": variables}, content_type="application/json")
        return response.json()

    def test_lists_come_whole_and_connections_in_pages(self) -> None:
        data = self.ask("{ cellTypes { name parent { name } } }")["data"]
        self.assertEqual(len(data["cellTypes"]), 26)
        self.assertIn({"name": "Th1 cell", "parent": {"name": "Helper T cell"}}, data["cellTypes"])
        seen, after = [], None
        while after != "":
            page = self.ask(
                """query ($after: String) { samples(first: 25, after: $after) {
                edges { node { code } } pageInfo { hasNextPage endCursor } } }""",
                after=after)["data"]["samples"]
            seen += [edge["node"]["code"] for edge in page["edges"]]
            after = page["pageInfo"]["endCursor"] if page["pageInfo"]["hasNextPage"] else ""
        self.assertEqual((len(seen), len(set(seen))), (61, 61))
        self.assertIn("exceeds the `first` limit of 100", self.ask(
            "{ samples(first: 101) { edges { cursor } } }")["errors"][0]["message"])

    def test_filters(self) -> None:
        def numbers(filters: str) -> list[str]:
            data = self.ask(f"{{ antibodies({filters}) {{ edges {{ node {{ catalogueNumber }} }} }} }}")
            return [edge["node"]["catalogueNumber"] for edge in data["data"]["antibodies"]["edges"]]

        self.assertEqual(numbers('target: "cd20"'), ["PMR-1020"])
        self.assertEqual(numbers('target: "MS4A1"'), ["PMR-1020"], "the gene of CD20")
        self.assertEqual(numbers("isotype: IGM"), ["LAB-1", "LAB-3", "TWA-66"])
        titles = self.ask("""{ experiments(startedFrom: "2026-10-01", startedTo: "2026-10-31") {
            edges { node { title } } } }""")["data"]["experiments"]["edges"]
        self.assertEqual(titles, [
            {"node": {"title": "Follicular helper T cells and their B cells"}}])

    def test_a_longer_list_takes_no_more_queries(self) -> None:
        # One to count and one to read. Markers and suppliers come along.
        with self.assertNumQueries(2):
            data = self.ask("{ antibodies { edges { node { target { name } supplier { name } } } } }")
        self.assertEqual(len(data["data"]["antibodies"]["edges"]), 31)

    CREATE = """mutation ($number: String!, $target: ID!, $isotype: Isotype!, $host: Host!) {
        createAntibody(catalogueNumber: $number, clone: "own-4", target: $target, host: $host,
                       isotype: $isotype, concentration: "0.50") {
            antibody { id catalogueNumber target { name } supplier { name } }
            errors { field messages }
        } }"""

    def test_an_antibody_is_created_and_used(self) -> None:
        marker = self.ask('{ markers(search: "ccr3") { id } }')["data"]["markers"][0]["id"]
        created = self.ask(self.CREATE, number="LAB-4", target=marker, host="MOUSE", isotype="IGG1")
        antibody = created["data"]["createAntibody"]["antibody"]
        self.assertEqual(created["data"]["createAntibody"]["errors"], [])
        self.assertEqual((antibody["target"]["name"], antibody["supplier"]), ("CCR3", None))
        experiment = self.ask("{ experiments(first: 1) { edges { node { id title } } } }")[
            "data"]["experiments"]["edges"][0]["node"]
        record = """mutation ($experiment: ID!, $antibody: ID!, $dilution: Int!) {
            recordStaining(experiment: $experiment, antibody: $antibody, dilution: $dilution) {
                staining { dilution experiment { title } } errors { field messages } } }"""
        first = self.ask(record, experiment=experiment["id"], antibody=antibody["id"], dilution=80)
        self.assertEqual(first["data"]["recordStaining"], {
            "staining": {"dilution": 80, "experiment": {"title": experiment["title"]}}, "errors": []})
        again = self.ask(record, experiment=experiment["id"], antibody=antibody["id"], dilution=0)
        self.assertEqual(again["data"]["recordStaining"], {"staining": None, "errors": [
            {"field": "dilution", "messages": ["Ensure this value is greater than or equal to 1."]},
            {"field": "record", "messages": ["This experiment already uses this antibody."]}]})
        self.assertEqual(Staining.objects.filter(antibody__catalogue_number="LAB-4").count(), 1)

    def test_a_mutation_that_is_wrong_saves_nothing(self) -> None:
        for change, field, message in (
                ({"host": "RABBIT"}, "isotype", "Choose IgG for an antibody from a rabbit"),
                ({"number": "PMR-1003"}, "catalogueNumber", "already exists"),
                ({"target": "999999"}, "target", "is not a valid choice"),
                ({"target": "CD4"}, "target", "must be an integer")):
            marker = str(Marker.objects.get(name="CCR3").pk)
            right = {"number": "LAB-4", "target": marker, "host": "MOUSE", "isotype": "IGG1"}
            result = self.ask(self.CREATE, **{**right, **change})["data"]["createAntibody"]
            self.assertIsNone(result["antibody"])
            self.assertEqual([error["field"] for error in result["errors"]], [field])
            self.assertIn(message, result["errors"][0]["messages"][0])
        self.assertEqual(Antibody.objects.count(), 31)

    def test_other_websites_and_links_cannot_change_anything(self) -> None:
        mutation = """mutation { createAntibody(catalogueNumber: "X", clone: "x", target: "%s",
            host: MOUSE, isotype: IGG1, concentration: "1") { errors { field } } }""" % (
                Marker.objects.get(name="CCR3").pk)
        for request in (
                lambda: self.client.post("/graphql", {"query": mutation}),
                lambda: self.client.post("/graphql", mutation, content_type="application/graphql"),
                lambda: self.client.get("/graphql", {"query": mutation})):
            self.assertIn(request().status_code, (400, 405))
        self.assertFalse(Antibody.objects.filter(catalogue_number="X").exists())

    def test_the_contact_of_a_supplier_is_not_part_of_the_api(self) -> None:
        self.assertIn("Cannot query field 'contactEmail'", self.ask(
            "{ suppliers { contactEmail } }")["errors"][0]["message"])
