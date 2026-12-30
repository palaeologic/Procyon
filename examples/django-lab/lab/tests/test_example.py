from io import StringIO

from django.apps import apps
from django.core.management import CommandError, call_command
from django.test import TransactionTestCase


class Example(TransactionTestCase):
    def load(self) -> str:
        """Starts from an empty lab, and returns everything in it afterwards."""
        out = StringIO()
        call_command("flush", interactive=False, stdout=StringIO())
        call_command("load_example", stdout=StringIO())
        call_command("dumpdata", "lab", stdout=out)
        return out.getvalue()

    def test_it_is_valid_and_the_same_every_time(self) -> None:
        first = self.load()
        for model in apps.get_app_config("lab").get_models():
            for record in model.objects.all():
                record.full_clean()
        with self.assertRaisesMessage(CommandError, "holds records already"):
            call_command("load_example")
        self.assertEqual(self.load(), first)
