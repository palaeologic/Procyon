"""Models that are hard to export, each for a reason of its own."""

from uuid import uuid4

import django
from django.contrib.auth.models import User
from django.contrib.contenttypes.fields import GenericForeignKey
from django.contrib.contenttypes.models import ContentType
from django.db import connection, models
from django.db.models.fields.related import RelatedField


class Dated(models.Model):
    """Has no table, so it is no class either."""

    added_on = models.DateField(null=True)

    class Meta:
        abstract = True


class Reagent(Dated):
    """Something that comes in a bottle.

    This second paragraph is for programmers.
    """

    name = models.CharField(max_length=300)
    similar = models.ManyToManyField("self")

    def __str__(self):
        return self.name


class Dye(Reagent):
    colour = models.CharField(max_length=20)


class TandemDye(Dye):
    second_colour = models.CharField("colour of the second part", max_length=20)
    ph = models.FloatField("pH", null=True)


class CheapReagent(Reagent):
    class Meta:
        proxy = True


class Room(models.Model):
    code = models.CharField(max_length=20, primary_key=True, db_comment="Painted on the door.")

    class Meta:
        db_table_comment = "Where shelves stand."


class Shelf(models.Model):
    number = models.CharField(max_length=20, unique=True)
    room = models.ForeignKey(Room, models.CASCADE)

    def __str__(self):
        return f"Shelf {self.number} in {self.room_id}"


class Present(models.Manager):
    def get_queryset(self):
        return super().get_queryset().filter(thrown_away=False)


class Bottle(models.Model):
    label = models.TextField()
    content = models.ForeignKey(CheapReagent, models.CASCADE, null=True, related_name="+")
    shelf = models.ForeignKey(Shelf, models.CASCADE, to_field="number", null=True)
    thrown_away = models.BooleanField(default=False)

    objects = Present()
    everything = models.Manager()


class Order(models.Model):
    bottles = models.ManyToManyField(Bottle, through="OrderLine", help_text="What was <b>bought</b>.")


class OrderLine(models.Model):
    order = models.ForeignKey(Order, models.CASCADE)
    bottle = models.ForeignKey(Bottle, models.CASCADE, null=True)
    price = models.DecimalField(max_digits=12, decimal_places=2)

    def __str__(self):
        return f"{self.bottle.content} on {self.bottle.shelf.room.code}"


class Scan(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid4)
    title = models.CharField(max_length=20)


class Tags(RelatedField):
    """Looks like a many-to-many field and isn't one, as in django-taggit."""

    many_to_many, many_to_one, one_to_many, one_to_one = True, False, False, False

    def __init__(self, **_):
        super().__init__(rel=models.ManyToManyRel(self, "tests.Reagent", through="tests.OrderLine"))

    def contribute_to_class(self, cls, *args, **options):
        super().contribute_to_class(cls, *args, **options)
        # Django also copies its models, and wants names instead of classes in a copy.
        if cls.__module__ != "__fake__":
            self.remote_field.through = OrderLine

    def contribute_to_related_class(self, *_):
        pass

    def m2m_db_table(self):
        return OrderLine._meta.db_table


class Remark(models.Model):
    text = models.TextField()
    tags = Tags()
    about_type = models.ForeignKey(ContentType, models.CASCADE, null=True)
    about_key = models.CharField(max_length=40, null=True)
    about = GenericForeignKey("about_type", "about_key")


class Amount:
    """What packages for money hand out. It can't be written like a number."""

    def __init__(self, number):
        self.number = number

    def __str__(self):
        return f"€{self.number}"


class MoneyField(models.DecimalField):
    def from_db_value(self, value, *_):
        return value and Amount(value)


class EncryptedField(models.TextField):
    """What packages call a column whose content they encrypt."""


class Everything(models.Model):
    class Level(models.IntegerChoices):
        LOW = 1, "Low"
        HIGH = 2, "High"

    code = models.SlugField(unique=True)
    description = models.TextField(blank=True)
    synonyms = models.JSONField(default=list)
    yes = models.BooleanField(null=True)
    whole = models.BigIntegerField(null=True)
    exact = models.DecimalField(max_digits=20, decimal_places=10, null=True)
    rough = models.FloatField(null=True)
    day = models.DateField(null=True)
    moment = models.DateTimeField(null=True)
    clock = models.TimeField(null=True)
    lasted = models.DurationField(null=True)
    level = models.IntegerField(choices=Level.choices, null=True)
    details = models.JSONField(null=True)
    picture = models.FileField(null=True)
    raw = models.BinaryField(null=True)
    address = models.GenericIPAddressField(null=True)
    price = MoneyField(max_digits=8, decimal_places=2, null=True)
    diagnosis = EncryptedField(blank=True)


class Group(models.Model):
    """Shares its name with a model of another app."""

    name = models.CharField(max_length=20)
    parent = models.ForeignKey("self", models.CASCADE, null=True)

    def __str__(self):
        return f"{self.parent} > {self.name}" if self.parent else self.name


class Donor(models.Model):
    code = models.CharField(max_length=20)
    contact = models.EmailField()
    password_hash = models.CharField(max_length=40)
    secretion = models.CharField(max_length=20, default="normal")

    def __str__(self):
        return f"{self.code} ({self.contact})"


class Visit(models.Model):
    donor = models.ForeignKey(Donor, models.CASCADE)
    nurse = models.ForeignKey(User, models.CASCADE, null=True)
    kind = models.CharField(max_length=20)

    def __str__(self):
        return {"plain": lambda: self.kind, "donor": lambda: f"Visit of {self.donor}",
                "code": lambda: f"Visit of {self.donor.code}", "nurse": lambda: str(self.nurse),
                "both": lambda: f"{self.nurse or 'Nobody'} saw {self.donor.code}",
                "count": lambda: str(Visit.objects.count()), "broken": lambda: self.nurse.name,
                "empty": lambda: ""}[self.kind]()


class ApiToken(models.Model):
    value = models.CharField(max_length=40)


class Login(models.Model):
    """Its key would show in every address."""

    session_key = models.CharField(max_length=40, primary_key=True)
    place = models.CharField(max_length=40)


if django.VERSION >= (5, 2):
    class Reading(models.Model):
        pk = models.CompositePrimaryKey("plate", "position")
        plate = models.CharField(max_length=20)
        position = models.IntegerField()
        value = models.GeneratedField(
            expression=models.F("position") * 2, output_field=models.IntegerField(),
            db_persist=True)


if connection.vendor == "postgresql":
    from django.contrib.postgres.fields import (
        ArrayField, DateRangeField, DateTimeRangeField, IntegerRangeField)
    from django.contrib.postgres.search import SearchVectorField

    class Booking(models.Model):
        rooms = ArrayField(models.CharField(max_length=5, choices=[("a1", "Cold room")]))
        days = DateRangeField(null=True)
        hours = DateTimeRangeField(null=True)
        seats = IntegerRangeField(null=True)
        breaks = ArrayField(IntegerRangeField(), null=True)
        words = SearchVectorField(null=True)
