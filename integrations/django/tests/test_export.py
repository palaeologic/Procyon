from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from io import StringIO
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from unittest import skipIf, skipUnless
from uuid import UUID

import django
from django.contrib.auth.models import User
from django.core.management import CommandError, call_command
from django.db import connection
from django.db.models import Model
from django.db.models.signals import post_init
from django.test import TestCase, TransactionTestCase, override_settings

from procyon_django.choice import is_private
from tests.models import (
    ApiToken, Bottle, CheapReagent, Donor, Dye, Everything, Group, Login, Order, OrderLine,
    Reagent, Remark, Room, Scan, Shelf, TandemDye, Visit)

BASE = "https://lab.example.org/"
SHORT = {
    "http://www.w3.org/1999/02/22-rdf-syntax-ns#": "rdf:", "http://purl.org/dc/terms/": "dct:",
    "http://www.w3.org/2000/01/rdf-schema#": "rdfs:", "http://www.w3.org/2002/07/owl#": "owl:",
    "http://www.w3.org/2001/XMLSchema#": "xsd:", "http://www.w3.org/2004/02/skos/core#": "skos:",
    BASE + "terms#": "", BASE + "id/": "id/"}
ADDRESS = r'<([^<>"{}|\\^`\x00-\x20]+)>'
LINE = re.compile(rf'{ADDRESS} {ADDRESS} (?:{ADDRESS}|("(?:[^"\\\n\r]|\\.)*")(?:\^\^{ADDRESS})?) \.')


def short(address: str) -> str:
    return next((name + address[len(space):] for space, name in SHORT.items()
                 if address.startswith(space)), address)


def at(record: Model) -> str:
    """The short address of a record. A narrower kind keeps the address of the broadest one."""
    broadest = [type(record), *record._meta.get_parent_list()][-1]
    return f"id/{broadest.__name__}-{record.pk}"


class Exported:
    """The output of the command, with short addresses, and what it said about it."""

    def __init__(self, *names: str, **options: object) -> None:
        out, said = StringIO(), StringIO()
        self.queries: list[str] = []

        def note(execute, sql, *rest):
            result = execute(sql, *rest)
            # What the command itself refused to ask never gets here.
            self.queries.append(sql)
            return result

        with connection.execute_wrapper(note):
            call_command("procyon_export", *names, base=BASE, stdout=out, stderr=said, **options)
        self.text, self.said = out.getvalue(), said.getvalue()
        self.facts = []
        for line in self.text.splitlines():
            subject, predicate, link, text, kind = LINE.fullmatch(line).groups()
            value = short(link) if link else json.loads(text)
            self.facts.append((short(subject), short(predicate),
                               (value, short(kind)) if kind else value))

    def of(self, subject: str | Model) -> dict[str, object]:
        """Everything about one subject. A list where a predicate has several values."""
        subject = subject if isinstance(subject, str) else at(subject)
        found: dict[str, object] = {}
        for _, predicate, value in (fact for fact in self.facts if fact[0] == subject):
            if predicate in found:
                known = found[predicate]
                value = [*known, value] if isinstance(known, list) else [known, value]
            found[predicate] = value
        return found

    def name(self, record: str | Model) -> object:
        return self.of(record).get("rdfs:label")

    def records(self) -> set[str]:
        return {fact[0] for fact in self.facts if fact[0].startswith("id/")}


class Definitions(TestCase):
    def test_words_come_from_the_code(self):
        found = Exported("tests", title="A lab")
        about = found.of(BASE)
        self.assertEqual((about["rdf:type"], about["dct:title"]), ("owl:Ontology", "A lab"))
        self.assertRegex(about["owl:versionInfo"], r"^\d{4}-\d\d-\d\d\.\d{4}$")
        self.assertEqual(found.of("Reagent"), {
            "rdf:type": "owl:Class", "rdfs:label": "Reagent",
            "rdfs:comment": "Something that comes in a bottle."})
        self.assertEqual(found.of("TandemDye_second_colour"), {
            "rdf:type": "owl:DatatypeProperty", "rdfs:label": "Colour of the second part",
            "rdfs:domain": "TandemDye", "rdfs:range": "xsd:string"})
        self.assertEqual(found.of("TandemDye_ph")["rdfs:label"], "pH")
        self.assertEqual(found.of("Order_bottles"), {
            "rdf:type": "owl:ObjectProperty", "rdfs:label": "Bottles",
            "rdfs:comment": "What was bought.", "rdfs:domain": "Order", "rdfs:range": "Bottle"})
        self.assertNotIn("rdfs:comment", found.of("Dye"), "Django's own docstring says nothing")
        self.assertEqual(found.of("Room")["rdfs:comment"], "Where shelves stand.")
        self.assertEqual(found.of("Room_code")["rdfs:comment"], "Painted on the door.")

    def test_inheritance_becomes_a_broader_class_and_abstract_parents_and_proxies_vanish(self):
        found = Exported("tests")
        self.assertEqual(found.of("Dye")["rdfs:subClassOf"], "Reagent")
        self.assertEqual(found.of("TandemDye")["rdfs:subClassOf"], "Dye")
        self.assertEqual(found.of("Reagent_added_on")["rdfs:range"], "xsd:date")
        self.assertEqual(found.of("Bottle_content")["rdfs:range"], "Reagent")
        for name in ("Dated", "CheapReagent", "Dye_name", "Dye_reagent_ptr", "Reagent_id"):
            self.assertEqual(found.of(name), {})

    def test_two_apps_may_use_one_name(self):
        found = Exported("tests.Group", "auth.Group")
        self.assertEqual(found.of("tests_Group")["rdfs:label"], "Group (Tests)")
        self.assertEqual(found.of("auth_Group")["rdfs:label"],
                         "Group (Authentication and Authorization)")
        # The address doesn't depend on what else is exported.
        self.assertEqual(Exported("tests.Group").of("tests_Group")["rdfs:label"], "Group")


class Records(TestCase):
    def test_every_kind_of_value(self):
        full = Everything.objects.create(
            code="all-of-it", description="Two\nlines, \"quotes\" and a \\", synonyms=["One", "Zwei ß"],
            yes=False, whole=-(2 ** 60), exact=Decimal("0.1000000000"), rough=float("inf"),
            day=date(2026, 3, 29), moment=datetime(2026, 7, 1, 12, 0, tzinfo=timezone.utc),
            clock=time(0, 0), lasted=timedelta(0), level=2, picture="scans/7.png", raw=b"\x00",
            details={"buffer": "PBS", "api_key": "K1", "steps": [{"password": "K2", "at": 4}]},
            address="192.0.2.1", price=Decimal("12.50"), diagnosis="K4")
        empty = Everything.objects.create(code="nothing", description=" ", details={"token": "K3"})
        found = Exported("tests.Everything")
        facts = found.of(full)
        self.assertEqual({name: facts[name] for name in facts if name.startswith("Everything_")}, {
            "Everything_code": "all-of-it", "Everything_yes": ("false", "xsd:boolean"),
            "Everything_whole": ("-1152921504606846976", "xsd:integer"),
            "Everything_exact": ("0.1000000000", "xsd:decimal"),
            "Everything_rough": ("INF", "xsd:double"),
            "Everything_day": ("2026-03-29", "xsd:date"),
            "Everything_moment": ("2026-07-01T14:00:00+02:00", "xsd:dateTime"),
            "Everything_clock": ("00:00:00", "xsd:time"), "Everything_lasted": "0:00:00",
            "Everything_level": "High", "Everything_picture": "scans/7.png",
            "Everything_details": '{"buffer": "PBS", "steps": [{"at": 4}]}',
            "Everything_address": "192.0.2.1", "Everything_price": "€12.50"})
        self.assertEqual(facts["dct:description"], "Two\nlines, \"quotes\" and a \\")
        self.assertEqual(facts["skos:altLabel"], ["One", "Zwei ß"])
        self.assertEqual(facts["dct:identifier"], "all-of-it")
        self.assertEqual(found.of(empty), {
            "rdf:type": "Everything", "rdfs:label": "nothing", "dct:identifier": "nothing",
            "Everything_code": "nothing"})
        self.assertIn("they hold binary data:\n  tests.Everything.raw (BinaryField)\n", found.said)
        self.assertIn("  tests.Everything.diagnosis (EncryptedField)\n", found.said)
        self.assertNotRegex(found.text + found.said, r"K\d")

    @skipUnless(connection.vendor == "postgresql", "only PostgreSQL has these kinds of fields")
    def test_lists_and_ranges_of_postgresql(self):
        from tests.models import Booking
        moment = datetime(2026, 1, 1, 8, 0, tzinfo=timezone.utc)
        full = Booking.objects.create(
            rooms=["a1", "b2"], days=(date(2026, 1, 1), date(2026, 2, 1)), hours=(moment, None),
            seats=(1, 10), breaks=[(1, 2), (5, 6)])
        empty = Booking.objects.create(rooms=[], seats=(4, 4))
        found = Exported("tests.Booking")
        self.assertEqual(found.of(full), {
            "rdf:type": "Booking", "rdfs:label": f"Booking {full.pk}",
            "Booking_rooms": ["Cold room", "b2"], "Booking_days": "[2026-01-01, 2026-02-01)",
            "Booking_hours": "[2026-01-01T09:00:00+01:00, )", "Booking_seats": "[1, 10)",
            "Booking_breaks": ["[1, 2)", "[5, 6)"]})
        self.assertEqual(found.of("Booking_seats")["rdfs:range"], "xsd:string")
        self.assertEqual(found.of(empty), {
            "rdf:type": "Booking", "rdfs:label": f"Booking {empty.pk}"})
        self.assertIn("  tests.Booking.words (SearchVectorField)\n", found.said)

    @override_settings(USE_TZ=False)
    def test_a_time_without_a_zone_gets_that_of_the_project(self):
        record = Everything.objects.create(code="winter", moment=datetime(2026, 1, 2, 3, 4))
        self.assertEqual(Exported("tests.Everything").of(record)["Everything_moment"],
                         ("2026-01-02T03:04:00+01:00", "xsd:dateTime"))

    def test_one_thing_keeps_one_address_whichever_table_a_link_leads_to(self):
        plain, dye = Reagent.objects.create(name="Buffer"), Dye.objects.create(name="Green")
        tandem = TandemDye.objects.create(name="Red", colour="green", second_colour="red")
        bottle = Bottle.objects.create(
            label="A", content=CheapReagent.objects.get(pk=tandem.pk))
        plain.similar.add(tandem)
        found = Exported("tests.Bottle", "tests.Reagent", "tests.Dye", "tests.TandemDye")
        self.assertEqual(at(tandem), f"id/Reagent-{tandem.pk}")
        self.assertEqual(found.of(tandem), {
            "rdf:type": "TandemDye", "rdfs:label": "Red", "Reagent_name": "Red",
            "Dye_colour": "green", "TandemDye_second_colour": "red",
            "Reagent_similar": at(plain)})
        self.assertEqual(found.of(dye)["rdf:type"], "Dye")
        self.assertEqual(found.of(plain)["rdf:type"], "Reagent")
        self.assertEqual(found.of(bottle)["Bottle_content"], at(tandem))
        # Alone, a narrower model takes over what it inherits.
        alone = Exported("tests.TandemDye")
        self.assertEqual(alone.of(f"id/TandemDye-{tandem.pk}")["TandemDye_name"], "Red")
        self.assertEqual(alone.records(), {f"id/TandemDye-{tandem.pk}"})

    def test_links_through_other_columns_and_tables(self):
        shelf = Shelf.objects.create(number="7", room=Room.objects.create(code="B 2/é"))
        first, second = (Bottle.objects.create(label=text, shelf=shelf) for text in "ab")
        order = Order.objects.create()
        lines = [OrderLine.objects.create(order=order, bottle=bottle, price=price)
                 for bottle, price in ((first, 2), (first, 3), (second, 5), (None, 1))]
        found = Exported("tests")
        self.assertEqual(found.of(first)["Bottle_shelf"], at(shelf))
        self.assertEqual(found.of(shelf)["Shelf_room"], "id/Room-B%202%2F%C3%A9")
        self.assertEqual(found.of("id/Room-B%202%2F%C3%A9")["Room_code"], "B 2/é")
        self.assertEqual(found.of(order)["Order_bottles"], [at(first), at(second)])
        self.assertEqual(found.of(lines[0])["OrderLine_bottle"], at(first))
        self.assertEqual(len(found.facts), len(set(found.facts)), "nothing is said twice")
        self.assertNotIn("missing or hidden", found.said)

    def test_generic_foreign_keys_lead_to_whatever_is_exported(self):
        dye = Dye.objects.create(name="Green")
        scan = Scan.objects.create(id=UUID(int=7), title="Plate")
        gone = Scan.objects.create(id=UUID(int=8))
        remarks = [Remark.objects.create(text="Look", about=target) for target in (
            dye, scan, User.objects.create(username="ann"), gone, None)]
        gone.delete()
        found = Exported("tests")
        self.assertEqual([found.of(remark).get("Remark_about") for remark in remarks],
                         [at(dye), f"id/Scan-{UUID(int=7)}", None, None, None])
        self.assertEqual(found.of("Remark_about"), {
            "rdf:type": "owl:ObjectProperty", "rdfs:label": "About", "rdfs:domain": "Remark"})
        self.assertEqual(found.of("Remark_about_key"), {})
        self.assertIn("no form for this kind of field:\n  tests.Remark.tags (Tags)\n", found.said)
        self.assertIn("missing or hidden:\n  2 links of tests.Remark.about\n", found.said)

    @skipIf(django.VERSION < (5, 2), "Django 5.2 introduced them")
    def test_composite_keys_and_generated_fields(self):
        from tests.models import Reading
        Reading.objects.create(plate="a,b", position=3)
        Reading.objects.create(plate="a", position=12)
        found = Exported("tests.Reading")
        self.assertEqual(found.records(), {"id/Reading-a%2Cb,3", "id/Reading-a,12"})
        self.assertEqual(found.of("id/Reading-a,12")["Reading_value"], ("24", "xsd:integer"))

    def test_records_that_a_manager_hides_leave_no_trace(self):
        shown = Bottle.objects.create(label="Shown")
        hidden = Bottle.objects.create(label="HIDDEN", thrown_away=True)
        order = Order.objects.create()
        for bottle in (shown, hidden):
            OrderLine.objects.create(order=order, bottle=bottle, price=1)
        found = Exported("tests")
        self.assertNotIn("HIDDEN", found.text)
        self.assertNotIn(f"Bottle-{hidden.pk}>", found.text)
        self.assertEqual(found.of(order)["Order_bottles"], at(shown))
        self.assertIn("  1 links of tests.OrderLine.bottle\n", found.said)


class Names(TestCase):
    def test_a_name_is_what_the_model_says_or_its_first_short_text(self):
        order = Order.objects.create()
        names = {
            Reagent.objects.create(name="Tris  buffer\n"): "Tris buffer",
            Reagent.objects.create(name="x" * 300): "x" * 199 + "…",
            Scan.objects.create(title="Plate 7"): "Plate 7",
            Scan.objects.create(id=UUID(int=2)): f"Scan {UUID(int=2)}",
            Bottle.objects.create(label="A text field may be long, but not one with this name"):
                "A text field may be long, but not one with this name",
            order: f"Order {order.pk}"}
        found = Exported("tests")
        self.assertEqual({record: found.name(record) for record in names}, names)

    def test_queries_never_grow_with_the_rows(self):
        def fill(numbers: range) -> OrderLine:
            for i in numbers:
                room = Room.objects.create(code=f"R{i}")
                shelf = Shelf.objects.create(number=str(i), room=room)
                bottle = Bottle.objects.create(
                    label="x", shelf=shelf, content=CheapReagent.objects.create(name=f"C{i}"))
                line = OrderLine.objects.create(
                    order=Order.objects.create(), bottle=bottle, price=1)
                Remark.objects.create(text="Look", about=bottle)
                Visit.objects.create(kind="count", donor=Donor.objects.create(code="d"))
            return line

        line = fill(range(5))
        few = Exported("tests")
        self.assertEqual(few.name(line), "C4 on R4")
        line = fill(range(5, 45))
        many = Exported("tests")
        self.assertEqual(many.name(line), "C44 on R44")
        self.assertEqual(len(many.queries), len(few.queries))

    def test_a_name_that_walks_up_a_tree_is_still_quick(self):
        groups = [Group.objects.create(name="g0")]
        for i in range(1, 12):
            groups.append(Group.objects.create(name=f"g{i}", parent=groups[-1]))
        for i in range(50):
            leaf = Group.objects.create(name=f"leaf{i}", parent=groups[-1])
        found = Exported("tests.Group")
        self.assertEqual(found.name(f"id/tests_Group-{groups[2].pk}"), "g0 > g1 > g2")
        self.assertEqual(found.name(f"id/tests_Group-{leaf.pk}").split(" > ")[-2:],
                         ["g11", "leaf49"])
        self.assertLess(len(found.queries), 20)

    def test_different_names_follow_different_keys(self):
        donor = Donor.objects.create(code="D1", contact="d@example.org")
        ann = User.objects.create(username="ann")
        visits = [Visit.objects.create(kind=kind, donor=donor, nurse=ann) for kind in (
            "plain", "code", "nurse", "count", "broken", "empty", "donor", "code")]
        # An empty key needs no join and hides nothing.
        visits.append(Visit.objects.create(kind="both", donor=donor))
        found = Exported("tests.Visit", "tests.Donor")
        plain = [f"Visit {visit.pk}" for visit in visits]
        self.assertEqual([found.name(visit) for visit in visits],
                         ["plain", "Visit of D1", *plain[2:7], "Visit of D1", "Nobody saw D1"])
        self.assertIn("2 of tests.Visit (auth.User)\n  1 of tests.Visit (tests.Donor.contact)\n",
                      found.said)
        self.assertIn("str() fails or asks the database:\n  2 of tests.Visit\n", found.said)
        found = Exported("tests.Visit", "tests.Donor", "tests.Donor.contact", "auth.User")
        self.assertEqual(found.name(visits[6]), "Visit of D1 (d@example.org)")
        self.assertEqual(found.name(visits[2]), "ann")


class Private(TestCase):
    def setUp(self):
        self.donor = Donor.objects.create(code="D1", contact="SECRET1", password_hash="SECRET2")
        self.visit = Visit.objects.create(
            kind="donor", donor=self.donor, nurse=User.objects.create(username="SECRET3"))
        self.token = ApiToken.objects.create(value="SECRET4")
        self.login = Login.objects.create(session_key="SECRET5", place="Here")

    def test_what_sounds_private_stays_out_and_is_named(self):
        found = Exported("tests")
        self.assertNotIn("SECRET", found.text + found.said)
        for name in ("Donor.contact", "Donor.password_hash", "ApiToken", "Login"):
            self.assertRegex(found.said, rf"tests\.{name}\b")
            self.assertEqual(found.of(name.replace(".", "_")), {})
        self.assertEqual(found.name(self.donor), f"Donor {self.donor.pk}")
        self.assertEqual(found.of(self.donor)["Donor_secretion"], "normal")
        # They aren't even read.
        self.assertNotRegex(" ".join(found.queries), "password_hash|contact")

    def test_naming_something_private_exports_it(self):
        found = Exported("tests", "tests.Donor.contact", "tests.ApiToken", "tests.Login.session_key")
        self.assertEqual(found.of(self.donor)["Donor_contact"], "SECRET1")
        self.assertEqual(found.name(self.donor), "D1 (SECRET1)")
        self.assertEqual(found.of(self.token)["ApiToken_value"], "SECRET4")
        self.assertEqual(found.of(self.login)["Login_place"], "Here")
        self.assertNotIn("SECRET2", found.text)

    def test_what_is_excluded_leaves_no_trace_not_even_in_a_name(self):
        found = Exported("tests", exclude=["tests.Donor"])
        self.assertNotRegex(found.text, "Donor|D1")
        self.assertEqual(found.name(self.visit), f"Visit {self.visit.pk}")
        found = Exported("tests", exclude=["tests.Donor.code", "tests.Visit.kind"])
        self.assertNotIn("D1", found.text)
        self.assertEqual((found.name(self.donor), found.name(self.visit)),
                         (f"Donor {self.donor.pk}", f"Visit {self.visit.pk}"))
        found = Exported("tests", exclude=["tests.OrderLine"])
        self.assertEqual(found.of("Order_bottles"), {})
        found = Exported("tests", exclude=["tests.OrderLine.bottle"])
        self.assertEqual(found.of("Order_bottles"), {})

    def test_private_names_are_whole_words(self):
        for name in ("password_hash", "pwd", "client_secret", "api_key", "authtoken", "session_id",
                     "contact_email", "e_mail"):
            self.assertTrue(is_private(name), name)
        for name in ("secretion", "secretes", "key", "keywords", "tokenizer", "obsession", "salt"):
            self.assertFalse(is_private(name), name)

    def test_an_argument_that_fits_nothing_is_refused(self):
        for names, exclude, message in (
                (["lib"], [], "This project has no lib."),
                (["tests.Bootle"], [], "no tests.Bootle"),
                (["tests"], ["tests.Donor.kode"], "no tests.Donor.kode"),
                (["tests.Donor.contact"], [], "Name its model or app too"),
                (["tests.CheapReagent"], [], "the model behind it instead: tests.Reagent"),
                (["tests"], ["tests.Donor.visit"], "the other end of tests.Visit.donor"),
                (["tests"], ["tests.Room.code"], "part of every address"),
                (["tests.Login"], [], "tests.Login.session_key, and with this key all of tests.Login"),
                (["tests.Donor"], ["tests"], "Nothing is left to export")):
            with self.assertRaisesRegex(CommandError, re.escape(message)):
                Exported(*names, exclude=exclude)
        with self.assertRaisesRegex(CommandError, "ends with a slash"):
            call_command("procyon_export", "tests", base="https://lab.example.org/#")


class Output(TransactionTestCase):
    def test_a_file_appears_only_when_it_is_complete(self):
        Reagent.objects.create(name="SECRET")
        with TemporaryDirectory() as folder:
            file, said = Path(folder).resolve() / "lab.nt", StringIO()
            call_command("procyon_export", "tests", output=file, stderr=said)
            before = file.read_text(encoding="utf-8")
            self.assertIn("SECRET", before)
            self.assertTrue(said.getvalue().endswith(f"  bun run open {file}\n"))

            def fail(**_: object) -> None:
                raise ValueError("SECRET")

            with self.when_read(fail), self.assertRaises(CommandError) as caught:
                call_command("procyon_export", "tests", output=file, stderr=StringIO())
            self.assertRegex(str(caught.exception), r"tests\.Reagent can't be read \(ValueError\)")
            self.assertNotIn("SECRET", str(caught.exception))
            self.assertEqual(file.read_text(encoding="utf-8"), before)
            self.assertEqual([path.name for path in Path(folder).iterdir()], ["lab.nt"])
            with self.assertRaisesRegex(CommandError, "Writing failed: No such file"):
                call_command("procyon_export", "tests", output=Path(folder) / "none" / "lab.nt")

    def test_it_only_ever_reads(self):
        Reagent.objects.create(name="Buffer")
        found = Exported("tests")
        for query in found.queries:
            self.assertRegex(query, r"^(SELECT|DECLARE|SET TRANSACTION|BEGIN|COMMIT)\b")

    @skipUnless(connection.vendor == "postgresql", "only PostgreSQL promises this")
    def test_the_database_refuses_to_change_anything_meanwhile(self):
        Reagent.objects.create(name="Buffer")

        def write(instance: Reagent, **_: object) -> None:
            Reagent.objects.filter(pk=instance.pk).update(name="Changed")

        with self.when_read(write), self.assertRaisesRegex(CommandError, "InternalError"):
            Exported("tests")
        self.assertEqual(Reagent.objects.get().name, "Buffer")

    @skipUnless(connection.vendor == "postgresql", "only PostgreSQL promises this")
    def test_what_others_change_meanwhile_does_not_get_in(self):
        Reagent.objects.create(name="Buffer")
        Scan.objects.create(title="Plate")
        other = connection.copy()
        self.addCleanup(other.close)

        def delete(**_: object) -> None:
            with other.cursor() as cursor:
                cursor.execute("DELETE FROM tests_scan")

        with self.when_read(delete):
            found = Exported("tests")
        self.assertEqual(Scan.objects.count(), 0)
        self.assertIn("Plate", {fact[2] for fact in found.facts})

    @contextmanager
    def when_read(self, act: Callable[..., None]) -> Iterator[None]:
        """Lets something happen while the first reagent is read."""
        post_init.connect(act, sender=Reagent)
        try:
            yield
        finally:
            post_init.disconnect(act, sender=Reagent)
