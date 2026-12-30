"""The lab's GraphQL API: queries with filters, and two mutations that check what they are given.

Antibodies, experiments, stainings and samples grow with the lab, so they come in pages, the way
Relay describes. The rest are short lists.
"""

from django.core.exceptions import NON_FIELD_ERRORS, ValidationError
from django.db.models import Model, Q, QuerySet
import graphene
from graphene import relay
from graphene_django import DjangoConnectionField, DjangoListField, DjangoObjectType
from graphene_django.types import ErrorType

from . import models

# Queries and mutations both need these, so they are defined once for the whole API.
Host, Isotype, Dye = (
    graphene.Enum.from_enum(choices, description=lambda value: value.label if value else None)
    for choices in (models.Antibody.Host, models.Antibody.Isotype, models.Antibody.Dye))


class Marker(DjangoObjectType):
    class Meta:
        model = models.Marker
        description = models.Marker.__doc__
        fields = ["id", "name", "gene_symbol", "other_names", "location", "description",
                  "cell_types", "antibodies"]


class CellType(DjangoObjectType):
    class Meta:
        model = models.CellType
        description = models.CellType.__doc__
        fields = ["id", "name", "lineage", "description", "parent", "subtypes", "markers",
                  "cytokines", "secretions", "responds_to", "samples"]


class Cytokine(DjangoObjectType):
    class Meta:
        model = models.Cytokine
        description = models.Cytokine.__doc__
        fields = ["id", "name", "gene_symbol", "description", "target_cells", "sources"]


class Secretion(DjangoObjectType):
    class Meta:
        model = models.Secretion
        description = models.Secretion.__doc__
        fields = ["id", "cell_type", "cytokine", "stimulus"]


class Supplier(DjangoObjectType):
    class Meta:
        model = models.Supplier
        description = models.Supplier.__doc__
        # Without the address of the contact. It is nobody's business outside the lab.
        fields = ["id", "name", "website", "antibodies"]


class Antibody(DjangoObjectType):
    host = Host(required=True, description="The animal that it comes from.")
    isotype = Isotype(required=True)
    dye = Dye(description="What makes it glow under the laser.")

    class Meta:
        model = models.Antibody
        description = models.Antibody.__doc__
        interfaces = [relay.Node]
        fields = ["catalogue_number", "clone", "target", "host", "isotype", "dye",
                  "concentration", "supplier", "stainings"]

    def resolve_dye(self, info: graphene.ResolveInfo) -> str | None:
        return self.dye or None


class Site(DjangoObjectType):
    class Meta:
        model = models.Site
        description = models.Site.__doc__
        fields = ["id", "name", "city", "latitude", "longitude", "teams", "experiments"]


class Team(DjangoObjectType):
    class Meta:
        model = models.Team
        description = models.Team.__doc__
        fields = ["id", "name", "site", "experiments"]


class Experiment(DjangoObjectType):
    class Meta:
        model = models.Experiment
        description = models.Experiment.__doc__
        interfaces = [relay.Node]
        fields = ["title", "method", "started_on", "team", "site", "stainings", "samples", "notes"]


class Staining(DjangoObjectType):
    class Meta:
        model = models.Staining
        description = models.Staining.__doc__
        interfaces = [relay.Node]
        fields = ["experiment", "antibody", "dilution"]


class Sample(DjangoObjectType):
    class Meta:
        model = models.Sample
        description = models.Sample.__doc__
        interfaces = [relay.Node]
        fields = ["code", "experiment", "cell_type", "collected_on", "million_cells", "alive",
                  "frozen_at"]


class Query(graphene.ObjectType):
    node = relay.Node.Field()

    antibodies = DjangoConnectionField(
        Antibody, isotype=Isotype(),
        target=graphene.String(description="Name or gene symbol of the marker it binds to."))
    experiments = DjangoConnectionField(
        Experiment, started_from=graphene.Date(), started_to=graphene.Date())
    samples = DjangoConnectionField(
        Sample, cell_type=graphene.String(description="Name of the kind of cell."))
    stainings = DjangoConnectionField(Staining)

    cell_types = DjangoListField(CellType, search=graphene.String())
    markers = DjangoListField(Marker, search=graphene.String())
    cytokines = DjangoListField(Cytokine)
    secretions = DjangoListField(Secretion)
    suppliers = DjangoListField(Supplier)
    teams = DjangoListField(Team)
    sites = DjangoListField(Site)

    # `select_related` brings what nearly everyone asks for along, instead of one query for each.

    def resolve_antibodies(root, info: graphene.ResolveInfo, target: str = "",
                           isotype: models.Antibody.Isotype | None = None, **_: object) -> QuerySet:
        found = models.Antibody.objects.select_related("target", "supplier")
        if target:
            found = found.filter(
                Q(target__name__iexact=target) | Q(target__gene_symbol__iexact=target))
        return found.filter(isotype=isotype) if isotype else found

    def resolve_experiments(root, info: graphene.ResolveInfo, started_from=None, started_to=None,
                            **_: object) -> QuerySet:
        found = models.Experiment.objects.select_related("team", "site")
        if started_from:
            found = found.filter(started_on__gte=started_from)
        return found.filter(started_on__lte=started_to) if started_to else found

    def resolve_samples(root, info: graphene.ResolveInfo, cell_type: str = "",
                        **_: object) -> QuerySet:
        found = models.Sample.objects.select_related("cell_type", "experiment")
        return found.filter(cell_type__name__iexact=cell_type) if cell_type else found

    def resolve_stainings(root, info: graphene.ResolveInfo, **_: object) -> QuerySet:
        return models.Staining.objects.select_related("antibody__target", "experiment")

    def resolve_cell_types(root, info: graphene.ResolveInfo, search: str = "") -> QuerySet:
        return models.CellType.objects.filter(name__icontains=search).select_related("parent")

    def resolve_markers(root, info: graphene.ResolveInfo, search: str = "") -> QuerySet:
        return models.Marker.objects.filter(
            Q(name__icontains=search) | Q(gene_symbol__icontains=search))


def save(record: Model) -> list[ErrorType]:
    """Checks a new record as Django's admin would. Saves it, or says what is wrong with it."""
    try:
        record.full_clean()
    except ValidationError as error:
        return ErrorType.from_errors({
            "record" if field == NON_FIELD_ERRORS else field: messages
            for field, messages in error.message_dict.items()})
    record.save()
    return []


class CreateAntibody(graphene.Mutation):
    """Adds an antibody. If there are errors, nothing was saved."""

    class Arguments:
        catalogue_number = graphene.String(required=True)
        clone = graphene.String(required=True)
        target = graphene.ID(required=True, description="The marker it binds to.")
        host = Host(required=True)
        isotype = Isotype(required=True)
        dye = Dye()
        concentration = graphene.Decimal(required=True, description="In mg/ml.")
        supplier = graphene.ID(description="Leave it out for an antibody that the lab made.")

    antibody = graphene.Field(Antibody)
    errors = graphene.List(graphene.NonNull(ErrorType), required=True)

    @staticmethod
    def mutate(root, info: graphene.ResolveInfo, target: str, supplier: str | None = None,
               **values: object) -> "CreateAntibody":
        antibody = models.Antibody(target_id=target, supplier_id=supplier, **values)
        errors = save(antibody)
        return CreateAntibody(antibody=None if errors else antibody, errors=errors)


class RecordStaining(graphene.Mutation):
    """Records that an experiment used an antibody. If there are errors, nothing was saved."""

    class Arguments:
        experiment = graphene.ID(required=True)
        antibody = graphene.ID(required=True)
        dilution = graphene.Int(required=True, description="100 stands for 1 part in 100.")

    staining = graphene.Field(Staining)
    errors = graphene.List(graphene.NonNull(ErrorType), required=True)

    @staticmethod
    def mutate(root, info: graphene.ResolveInfo, experiment: str, antibody: str,
               dilution: int) -> "RecordStaining":
        find = relay.Node.get_node_from_global_id
        staining = models.Staining(
            experiment=find(info, experiment, only_type=Experiment),
            antibody=find(info, antibody, only_type=Antibody), dilution=dilution)
        errors = save(staining)
        return RecordStaining(staining=None if errors else staining, errors=errors)


class Mutation(graphene.ObjectType):
    create_antibody = CreateAntibody.Field()
    record_staining = RecordStaining.Field()


schema = graphene.Schema(query=Query, mutation=Mutation)
