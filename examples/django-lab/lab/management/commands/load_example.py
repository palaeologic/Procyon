from django.core.management.base import BaseCommand, CommandError

from lab.example import load
from lab.models import CellType


class Command(BaseCommand):
    help = "Fills an empty lab with the records of the example."

    def handle(self, **options) -> None:
        if CellType.objects.exists():
            raise CommandError(
                "The lab holds records already. To start again, empty it: python manage.py flush")
        self.stdout.write(f"The lab now holds {load()} records.")
