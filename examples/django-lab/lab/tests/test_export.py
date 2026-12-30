from io import StringIO

from django.core.management import call_command
from django.test import TestCase

from lab.example import load
from lab.models import Antibody, Experiment, Marker, Staining


class Export(TestCase):
    def test_the_whole_lab_and_what_is_new_in_it(self) -> None:
        load()
        antibody = Antibody.objects.create(
            catalogue_number="LAB-4", clone="own-4", target=Marker.objects.get(name="CCR3"),
            host="mouse", isotype="igg1", concentration="0.50")
        experiment = Experiment.objects.get(title="Mast cells and basophils")
        Staining.objects.create(experiment=experiment, antibody=antibody, dilution=80)
        out, said = StringIO(), StringIO()
        call_command("procyon_export", "lab", stdout=out, stderr=said)
        self.assertIn("271 records in all, with 527 links", said.getvalue())
        lines = out.getvalue()
        base = "<https://example.org/project/"
        node = f"{base}id/Antibody-{antibody.pk}>"
        self.assertIn(
            f'{node} <http://www.w3.org/2000/01/rdf-schema#label> "Anti-CCR3 own-4" .\n', lines)
        self.assertIn(
            f"{base}id/Experiment-{experiment.pk}> {base}terms#Experiment_antibodies> {node} .\n",
            lines)
        self.assertIn("lab.Supplier.contact_email", said.getvalue())
        self.assertNotIn("orders@", lines)
