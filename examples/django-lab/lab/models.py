"""An immunology teaching lab.

Everything about the lab itself is made up. What it says about cells, markers and cytokines is
textbook knowledge about people, simplified for teaching.

Procyon takes its words from here. A docstring explains a class, `verbose_name` names an attribute
or a link, and `help_text` explains it. A link reads best when its name is a verb.
"""

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models


class Marker(models.Model):
    """A molecule that tells one kind of cell from another."""

    class Place(models.TextChoices):
        SURFACE = "surface", "On the surface of the cell"
        INSIDE = "inside", "Inside the cell"

    name = models.CharField(max_length=40, unique=True)
    gene_symbol = models.CharField(
        max_length=20, unique=True,
        help_text="Official symbol of the human gene. For a group of molecules, that of one part.")
    other_names = models.CharField(max_length=120, blank=True)
    place = models.CharField("found", max_length=10, choices=Place, default=Place.SURFACE)
    description = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class CellType(models.Model):
    """A kind of cell in the blood or the tissues that takes part in immune defence."""

    class Lineage(models.TextChoices):
        LYMPHOID = "lymphoid", "Lymphoid"
        MYELOID = "myeloid", "Myeloid"

    name = models.CharField(max_length=60, unique=True)
    lineage = models.CharField(
        max_length=10, choices=Lineage, blank=True,
        help_text="The branch of blood formation it comes from. Empty if that isn't one branch.")
    parent = models.ForeignKey(
        "self", models.PROTECT, null=True, blank=True, related_name="subtypes",
        verbose_name="is a kind of", help_text="The next broader kind of cell.")
    markers = models.ManyToManyField(
        Marker, blank=True, related_name="cell_types", verbose_name="carries",
        help_text="A marker by which this kind of cell is usually recognised.")
    cytokines = models.ManyToManyField(
        "Cytokine", through="Secretion", related_name="sources", verbose_name="secretes",
        help_text="A cytokine that this kind of cell releases when something stimulates it.")
    description = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Cytokine(models.Model):
    """A small protein with which cells of the immune system send each other messages."""

    name = models.CharField(max_length=60, unique=True)
    gene_symbol = models.CharField(
        max_length=20, unique=True,
        help_text="Official symbol of the human gene. For two linked chains, that of one.")
    acts_on = models.ManyToManyField(
        CellType, blank=True, related_name="responds_to", verbose_name="acts on",
        help_text="A kind of cell that changes what it does when this cytokine reaches it.")
    description = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Secretion(models.Model):
    """What makes a kind of cell release a cytokine."""

    cell_type = models.ForeignKey(CellType, models.CASCADE, related_name="secretions")
    cytokine = models.ForeignKey(Cytokine, models.CASCADE, related_name="secretions")
    stimulus = models.CharField(max_length=60, help_text="What the cells were exposed to.")

    class Meta:
        ordering = ["cell_type", "cytokine", "stimulus"]
        constraints = [models.UniqueConstraint(
            fields=["cell_type", "cytokine", "stimulus"], name="each_secretion_once")]

    def __str__(self) -> str:
        return f"{self.cell_type} secretes {self.cytokine}"


class Supplier(models.Model):
    """A company that sells antibodies."""

    name = models.CharField(max_length=60, unique=True)
    website = models.URLField(blank=True)
    contact_email = models.EmailField(blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Antibody(models.Model):
    """An antibody that finds one marker, so that cells with that marker can be seen."""

    class Host(models.TextChoices):
        MOUSE = "mouse", "Mouse"
        RAT = "rat", "Rat"
        RABBIT = "rabbit", "Rabbit"

    class Isotype(models.TextChoices):
        IGG = "igg", "IgG"
        IGG1 = "igg1", "IgG1"
        IGG2A = "igg2a", "IgG2a"
        IGG2B = "igg2b", "IgG2b"
        IGM = "igm", "IgM"

    class Dye(models.TextChoices):
        FITC = "fitc", "FITC"
        PE = "pe", "PE"
        APC = "apc", "APC"

    catalogue_number = models.CharField(max_length=20, unique=True)
    clone = models.CharField(max_length=20)
    target = models.ForeignKey(
        Marker, models.PROTECT, related_name="antibodies", verbose_name="binds to")
    host = models.CharField("made in", max_length=10, choices=Host)
    isotype = models.CharField(max_length=10, choices=Isotype)
    dye = models.CharField(
        max_length=10, choices=Dye, blank=True, help_text="What makes it glow under the laser.")
    concentration = models.DecimalField(
        "concentration in mg/ml", max_digits=5, decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))])
    supplier = models.ForeignKey(
        Supplier, models.PROTECT, null=True, blank=True, related_name="antibodies",
        verbose_name="sold by", help_text="Empty for an antibody that the lab made itself.")

    class Meta:
        ordering = ["catalogue_number"]
        verbose_name_plural = "antibodies"

    def __str__(self) -> str:
        return f"Anti-{self.target} {self.clone}"

    def clean(self) -> None:
        # Mice and rats have several kinds of IgG. Rabbits have only one.
        if (self.host == self.Host.RABBIT) != (self.isotype == self.Isotype.IGG):
            raise ValidationError(
                {"isotype": "Choose IgG for an antibody from a rabbit, and only for those."})


class Site(models.Model):
    """A building where the lab works."""

    name = models.CharField(max_length=60, unique=True)
    city = models.CharField(max_length=60)
    latitude = models.DecimalField(
        max_digits=7, decimal_places=4, help_text="Of the city, not of the building.",
        validators=[MinValueValidator(-90), MaxValueValidator(90)])
    longitude = models.DecimalField(
        max_digits=7, decimal_places=4, help_text="Of the city, not of the building.",
        validators=[MinValueValidator(-180), MaxValueValidator(180)])

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Team(models.Model):
    """A group that plans and runs experiments."""

    name = models.CharField(max_length=60, unique=True)
    site = models.ForeignKey(
        Site, models.PROTECT, related_name="teams", verbose_name="is based at")

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Experiment(models.Model):
    """One experiment, from the first sample to the last measurement."""

    class Method(models.TextChoices):
        CYTOMETRY = "cytometry", "Flow cytometry"
        SORTING = "sorting", "Cell sorting"
        MICROSCOPY = "microscopy", "Fluorescence microscopy"

    title = models.CharField(max_length=120, unique=True)
    method = models.CharField(max_length=20, choices=Method)
    started_on = models.DateField()
    team = models.ForeignKey(
        Team, models.PROTECT, related_name="experiments", verbose_name="is run by")
    site = models.ForeignKey(
        Site, models.PROTECT, related_name="experiments", verbose_name="takes place at")
    antibodies = models.ManyToManyField(
        Antibody, through="Staining", related_name="experiments", verbose_name="uses")
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["started_on", "title"]

    def __str__(self) -> str:
        return self.title


class Staining(models.Model):
    """How an experiment used an antibody."""

    experiment = models.ForeignKey(Experiment, models.CASCADE, related_name="stainings")
    antibody = models.ForeignKey(Antibody, models.PROTECT, related_name="stainings")
    dilution = models.PositiveIntegerField(
        help_text="100 means that one part of antibody was mixed with 99 parts of buffer.",
        validators=[MinValueValidator(1), MaxValueValidator(100_000)])

    class Meta:
        ordering = ["experiment", "antibody"]
        constraints = [models.UniqueConstraint(
            fields=["experiment", "antibody"], name="each_antibody_once_per_experiment",
            violation_error_message="This experiment already uses this antibody.")]

    def __str__(self) -> str:
        return f"{self.antibody} in “{self.experiment}”"


class Sample(models.Model):
    """A tube of cells that belongs to an experiment."""

    code = models.CharField(max_length=20, unique=True)
    experiment = models.ForeignKey(
        Experiment, models.CASCADE, related_name="samples", verbose_name="belongs to")
    cell_type = models.ForeignKey(
        CellType, models.PROTECT, related_name="samples", verbose_name="contains")
    collected_on = models.DateField()
    million_cells = models.DecimalField("cells, in millions", max_digits=6, decimal_places=2)
    alive = models.DecimalField("living cells, in percent", max_digits=4, decimal_places=1)
    frozen_at = models.DateTimeField(
        "frozen", null=True, blank=True, help_text="Empty if it was used fresh.")

    class Meta:
        ordering = ["code"]

    def __str__(self) -> str:
        return f"Sample {self.code}"
