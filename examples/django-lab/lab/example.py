"""The records of the example. The same ones in the same order every time.

The lab, its people's work, suppliers, clones and catalogue numbers are made up, and only the
cities are real. The facts about cells, markers and cytokines are textbook knowledge about people,
simplified for teaching. Don't use them as a reference.
"""

from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.db import transaction
from django.utils.timezone import make_aware

from .models import (
    Antibody, CellType, Cytokine, Experiment, Marker, Sample, Secretion, Site, Staining, Supplier,
    Team)

SURFACE, INSIDE = Marker.Place
LYMPHOID, MYELOID = CellType.Lineage
CYTOMETRY, SORTING, MICROSCOPY = Experiment.Method

# Name, gene, other names, where it is found, description.
MARKERS = [
    ("CD3", "CD3E", "", SURFACE, "Belongs to the T cell receptor and passes its signal on into the cell."),
    ("CD4", "CD4", "", SURFACE, "Helps the T cell receptor to recognise peptides on MHC class II."),
    ("CD8", "CD8A", "", SURFACE, "Helps the T cell receptor to recognise peptides on MHC class I."),
    ("CD11b", "ITGAM", "Integrin alpha M", SURFACE, "Holds on to blood vessel walls, and to microbes that complement has marked."),
    ("CD11c", "ITGAX", "Integrin alpha X", SURFACE, "An adhesion molecule. There is much of it on dendritic cells."),
    ("CD14", "CD14", "", SURFACE, "Helps to recognise lipopolysaccharide, a part of many bacteria."),
    ("CD16", "FCGR3A", "Fc gamma receptor III", SURFACE, "Binds the stem of IgG, so that the cell can attack what antibodies have marked."),
    ("CD19", "CD19", "", SURFACE, "Makes B cells more sensitive to their antigen."),
    ("CD20", "MS4A1", "", SURFACE, "Found on B cells until they turn into plasma cells."),
    ("CD25", "IL2RA", "Interleukin 2 receptor alpha chain", SURFACE, "The part of the interleukin 2 receptor that makes it bind tightly."),
    ("CD27", "CD27", "", SURFACE, "Marks B cells that have already met their antigen."),
    ("CD34", "CD34", "", SURFACE, "Found on blood stem cells and in small blood vessels."),
    ("CD38", "CD38", "", SURFACE, "An enzyme. There is very much of it on plasma cells."),
    ("CD45", "PTPRC", "Leukocyte common antigen", SURFACE, "Found on all white blood cells."),
    ("CD56", "NCAM1", "Neural cell adhesion molecule", SURFACE, "An adhesion molecule that nerve cells have too."),
    ("CD66b", "CEACAM8", "", SURFACE, "Found on neutrophils and eosinophils."),
    ("CD68", "CD68", "", INSIDE, "Sits mostly in the membrane of lysosomes, where macrophages digest what they swallow."),
    ("CD117", "KIT", "Stem cell factor receptor", SURFACE, "Receives the growth signal of stem cell factor."),
    ("CD123", "IL3RA", "Interleukin 3 receptor alpha chain", SURFACE, "The part of the receptor that recognises interleukin 3."),
    ("CD138", "SDC1", "Syndecan-1", SURFACE, "Holds plasma cells in their place in the bone marrow."),
    ("CD303", "CLEC4C", "BDCA-2", SURFACE, "In blood, found only on plasmacytoid dendritic cells."),
    ("CCR3", "CCR3", "CD193", SURFACE, "Receptor for the chemokines that attract eosinophils."),
    ("CCR6", "CCR6", "CD196", SURFACE, "Receptor for the chemokine CCL20."),
    ("CXCR3", "CXCR3", "CD183", SURFACE, "Receptor for chemokines that appear in answer to interferon gamma."),
    ("CXCR5", "CXCR5", "CD185", SURFACE, "Receptor for the chemokine CXCL13, which leads cells into B cell follicles."),
    ("CRTH2", "PTGDR2", "CD294", SURFACE, "Receptor for prostaglandin D2."),
    ("FcεRI", "FCER1A", "High-affinity IgE receptor", SURFACE, "Binds IgE so tightly that the cell carries it around, ready to react."),
    ("FOXP3", "FOXP3", "", INSIDE, "Transcription factor that makes a T cell a regulatory one."),
    ("GATA3", "GATA3", "", INSIDE, "Transcription factor that turns helper T cells into Th2 cells."),
    ("HLA-DR", "HLA-DRA", "", SURFACE, "An MHC class II molecule. It shows peptides to helper T cells."),
    ("PD-1", "PDCD1", "CD279", SURFACE, "Slows T cells down when it meets PD-L1 or PD-L2."),
    ("RORγt", "RORC", "", INSIDE, "Transcription factor that turns helper T cells into Th17 cells."),
    ("Siglec-8", "SIGLEC8", "", SURFACE, "Found on eosinophils and mast cells."),
    ("T-bet", "TBX21", "", INSIDE, "Transcription factor that turns helper T cells into Th1 cells."),
    ("TCRγδ", "TRDC", "", SURFACE, "The T cell receptor with a gamma and a delta chain."),
]

# Name, lineage, the broader kind, markers, description. Broader ones come first.
CELL_TYPES = [
    ("Blood stem cell", "", "", "CD34 CD117", "Gives rise to all cells of the blood."),
    ("T cell", LYMPHOID, "", "CD3 CD45", "A lymphocyte that matures in the thymus."),
    ("Helper T cell", LYMPHOID, "T cell", "CD3 CD4", "Directs other cells by means of cytokines."),
    ("Th1 cell", LYMPHOID, "Helper T cell", "CXCR3 T-bet", "Helps against microbes that live inside cells."),
    ("Th2 cell", LYMPHOID, "Helper T cell", "CRTH2 GATA3", "Helps against worms, and takes part in allergies."),
    ("Th17 cell", LYMPHOID, "Helper T cell", "CCR6 RORγt", "Helps against bacteria and fungi that live outside cells."),
    ("Follicular helper T cell", LYMPHOID, "Helper T cell", "CXCR5 PD-1", "Helps B cells to make better antibodies."),
    ("Regulatory T cell", LYMPHOID, "T cell", "CD4 CD25 FOXP3", "Keeps immune responses in check."),
    ("Cytotoxic T cell", LYMPHOID, "T cell", "CD3 CD8", "Kills cells that show a foreign peptide on MHC class I."),
    ("Gamma delta T cell", LYMPHOID, "T cell", "CD3 TCRγδ", "Has a T cell receptor of another kind. Many live in the lining of the gut."),
    ("B cell", LYMPHOID, "", "CD19 CD20 CD45 HLA-DR", "Can turn into cells that make antibodies."),
    ("Memory B cell", LYMPHOID, "B cell", "CD19 CD20 CD27", "Remembers an antigen and reacts faster the next time."),
    ("Plasma cell", LYMPHOID, "B cell", "CD38 CD138", "Makes large amounts of antibody."),
    ("Natural killer cell", LYMPHOID, "", "CD16 CD45 CD56", "Kills infected cells and tumour cells without having met them before."),
    ("Monocyte", MYELOID, "", "CD11b CD14 HLA-DR", "Travels in the blood and can turn into a macrophage in the tissues."),
    ("Classical monocyte", MYELOID, "Monocyte", "CD14", "The most common monocyte in the blood."),
    ("Non-classical monocyte", MYELOID, "Monocyte", "CD16", "Patrols the walls of blood vessels."),
    ("Macrophage", MYELOID, "", "CD68 HLA-DR", "Swallows microbes and dead cells."),
    ("Granulocyte", MYELOID, "", "CD45", "A white blood cell that is full of granules."),
    ("Neutrophil", MYELOID, "Granulocyte", "CD11b CD66b", "The most common white blood cell, and among the first to reach an infection."),
    ("Eosinophil", MYELOID, "Granulocyte", "CCR3 Siglec-8", "Attacks worms, and takes part in allergies."),
    ("Basophil", MYELOID, "Granulocyte", "CD123 FcεRI", "The rarest granulocyte. It releases histamine."),
    ("Mast cell", MYELOID, "", "CD117 FcεRI", "Lives in the tissues and releases histamine in an allergy."),
    ("Dendritic cell", "", "", "HLA-DR", "Takes up antigens and shows them to T cells."),
    ("Conventional dendritic cell", MYELOID, "Dendritic cell", "CD11c HLA-DR", "Is best at starting the response of T cells."),
    ("Plasmacytoid dendritic cell", "", "Dendritic cell", "CD123 CD303", "Releases much interferon alpha when it meets a virus."),
]

# Name, gene, the cells it acts on, description.
CYTOKINES = [
    ("Interleukin 1 beta", "IL1B", ["Helper T cell"], "Drives fever and inflammation."),
    ("Interleukin 2", "IL2", ["T cell", "Natural killer cell"], "Makes T cells multiply."),
    ("Interleukin 4", "IL4", ["B cell", "Helper T cell"], "Makes B cells switch to IgE, and helper T cells turn into Th2 cells."),
    ("Interleukin 5", "IL5", ["Eosinophil"], "Lets eosinophils grow and live longer."),
    ("Interleukin 6", "IL6", ["B cell"], "Drives fever, and helps B cells to turn into plasma cells."),
    ("Interleukin 8", "CXCL8", ["Neutrophil"], "Attracts neutrophils."),
    ("Interleukin 10", "IL10", ["Dendritic cell", "Macrophage"], "Calms immune responses."),
    ("Interleukin 12", "IL12A", ["Helper T cell", "Natural killer cell"], "Makes helper T cells turn into Th1 cells."),
    ("Interleukin 13", "IL13", ["B cell", "Macrophage"], "Does much the same as interleukin 4, and makes the airways produce mucus."),
    ("Interleukin 17A", "IL17A", [], "Makes the lining of organs call for neutrophils."),
    ("Interleukin 21", "IL21", ["B cell"], "Helps B cells to multiply and mature."),
    ("Interferon alpha", "IFNA1", ["Natural killer cell"], "Makes cells resist viruses."),
    ("Interferon gamma", "IFNG", ["Macrophage"], "Makes macrophages better at killing what they have swallowed."),
    ("Transforming growth factor beta 1", "TGFB1", ["T cell"], "Slows T cells down."),
    ("Tumour necrosis factor", "TNF", ["Macrophage", "Neutrophil"], "Drives inflammation."),
]

# Stimulus, and what each kind of cell releases then.
SECRETIONS = [
    ("Anti-CD3 and anti-CD28", {
        "Helper T cell": ["Interleukin 2"], "Th1 cell": ["Interferon gamma", "Interleukin 2"],
        "Th2 cell": ["Interleukin 4"], "Th17 cell": ["Interleukin 17A"],
        "Follicular helper T cell": ["Interleukin 21"], "Cytotoxic T cell": ["Interferon gamma"],
        "Regulatory T cell": ["Interleukin 10", "Transforming growth factor beta 1"]}),
    ("PMA and ionomycin", {
        "Th1 cell": ["Interferon gamma", "Tumour necrosis factor"],
        "Th2 cell": ["Interleukin 4", "Interleukin 5", "Interleukin 13"],
        "Th17 cell": ["Interleukin 17A"], "Cytotoxic T cell": ["Tumour necrosis factor"],
        "Gamma delta T cell": ["Interferon gamma"], "Natural killer cell": ["Tumour necrosis factor"]}),
    ("Lipopolysaccharide", {
        "Monocyte": ["Interleukin 1 beta", "Interleukin 6", "Interleukin 8", "Tumour necrosis factor"],
        "Macrophage": ["Interleukin 6", "Interleukin 10", "Interleukin 12", "Tumour necrosis factor"],
        "Conventional dendritic cell": ["Interleukin 6", "Interleukin 12"],
        "Neutrophil": ["Interleukin 8"]}),
    ("IgE and its antigen", {
        "Basophil": ["Interleukin 4", "Interleukin 13"],
        "Mast cell": ["Interleukin 13", "Tumour necrosis factor"]}),
    ("Interleukin 12", {"Natural killer cell": ["Interferon gamma"]}),
    ("Influenza virus", {"Plasmacytoid dendritic cell": ["Interferon alpha"]}),
]

# Name, address, contact.
SUPPLIERS = [
    ("Lantern Street Biologicals", "https://lantern-street.example.org/", ""),
    ("Paper Moon Reagents", "https://paper-moon.example.org/", "orders@paper-moon.example.org"),
    ("Tin Whistle Antibodies", "", "hello@tin-whistle.example.org"),
]

# Catalogue number, clone, target, host, isotype, dye, mg/ml. Its first letters name the supplier.
ANTIBODIES = [
    ("PMR-1003", "Q3-17", "CD3", "mouse", "igg1", "fitc", "0.50"),
    ("PMR-1004", "Q4-02", "CD4", "mouse", "igg1", "pe", "0.20"),
    ("PMR-1008", "Q8-31", "CD8", "mouse", "igg2a", "apc", "0.20"),
    ("PMR-1019", "Q19-08", "CD19", "mouse", "igg1", "fitc", "0.50"),
    ("PMR-1020", "Q20-11", "CD20", "mouse", "igg2b", "pe", "0.20"),
    ("PMR-1025", "Q25-05", "CD25", "mouse", "igg1", "apc", "0.10"),
    ("PMR-1027", "Q27-44", "CD27", "mouse", "igg1", "apc", "0.10"),
    ("PMR-1038", "Q38-09", "CD38", "mouse", "igg1", "pe", "0.20"),
    ("PMR-1045", "Q45-21", "CD45", "rat", "igg2b", "apc", "0.25"),
    ("PMR-1138", "Q138-6", "CD138", "mouse", "igg1", "fitc", "0.40"),
    ("TWA-14", "tw-114", "CD14", "mouse", "igg2a", "fitc", "0.50"),
    ("TWA-16", "tw-116", "CD16", "mouse", "igg1", "pe", "0.20"),
    ("TWA-11B", "tw-211", "CD11b", "rat", "igg2b", "apc", "0.20"),
    ("TWA-11C", "tw-311", "CD11c", "mouse", "igg1", "pe", "0.20"),
    ("TWA-56", "tw-156", "CD56", "mouse", "igg1", "apc", "0.10"),
    ("TWA-66", "tw-166", "CD66b", "mouse", "igm", "fitc", "0.50"),
    ("TWA-117", "tw-117", "CD117", "mouse", "igg1", "apc", "0.10"),
    ("TWA-123", "tw-123", "CD123", "mouse", "igg2a", "pe", "0.20"),
    ("TWA-303", "tw-303", "CD303", "mouse", "igg2a", "fitc", "0.30"),
    ("TWA-DR", "tw-401", "HLA-DR", "mouse", "igg2a", "apc", "0.10"),
    ("LSB-0068", "L-68", "CD68", "rabbit", "igg", "", "1.00"),
    ("LSB-0101", "L-101", "FOXP3", "rat", "igg2a", "pe", "0.20"),
    ("LSB-0102", "L-102", "GATA3", "rabbit", "igg", "apc", "0.35"),
    ("LSB-0103", "L-103", "T-bet", "rabbit", "igg", "fitc", "0.35"),
    ("LSB-0104", "L-104", "RORγt", "rat", "igg1", "pe", "0.20"),
    ("LSB-0201", "L-201", "CXCR3", "mouse", "igg1", "pe", "0.20"),
    ("LSB-0202", "L-202", "CRTH2", "rat", "igg2a", "apc", "0.10"),
    ("LSB-0203", "L-203", "CCR6", "mouse", "igg2b", "apc", "0.10"),
    ("LAB-1", "own-1", "CXCR5", "mouse", "igm", "fitc", "0.75"),
    ("LAB-2", "own-2", "PD-1", "mouse", "igg1", "pe", "0.60"),
    ("LAB-3", "own-3", "FcεRI", "rat", "igm", "fitc", "0.45"),
]
SOLD_BY = {"PMR": "Paper Moon Reagents", "TWA": "Tin Whistle Antibodies",
           "LSB": "Lantern Street Biologicals"}

# Name, city, latitude, longitude.
SITES = [
    ("Canal House", "Utrecht", "52.0907", "5.1214"),
    ("Garden Pavilion", "Kyoto", "35.0116", "135.7681"),
    ("Harbour Building", "Lisbon", "38.7223", "-9.1393"),
    ("Hilltop Campus", "Edinburgh", "55.9533", "-3.1883"),
    ("Lakeside Centre", "Zurich", "47.3769", "8.5417"),
    ("Riverside Annex", "Montréal", "45.5019", "-73.5674"),
]
TEAMS = [
    ("Antibody Workshop", "Lakeside Centre"), ("Cytometry Course", "Canal House"),
    ("Innate Immunity Group", "Hilltop Campus"), ("Microscopy Club", "Riverside Annex"),
    ("T Cell Group", "Harbour Building"),
]

# Title, method, start, team, site, antibodies with their dilution, samples by kind, notes.
EXPERIMENTS = [
    ("Helper and cytotoxic T cells in blood", CYTOMETRY, "2026-01-12", "Cytometry Course", "Canal House",
     {"PMR-1003": 50, "PMR-1004": 100, "PMR-1008": 100}, {"Helper T cell": 3, "Cytotoxic T cell": 3},
     "First practical of the course. Everyone stained a sample of their own."),
    ("B cells on their way to plasma cells", CYTOMETRY, "2026-02-03", "Antibody Workshop", "Lakeside Centre",
     {"PMR-1019": 50, "PMR-1020": 100, "PMR-1027": 200, "PMR-1038": 100, "PMR-1138": 50},
     {"B cell": 2, "Memory B cell": 2, "Plasma cell": 2}, ""),
    ("Regulatory T cells after a week in culture", CYTOMETRY, "2026-02-17", "T Cell Group", "Harbour Building",
     {"PMR-1004": 100, "PMR-1025": 200, "LSB-0101": 50}, {"Regulatory T cell": 5}, ""),
    ("Telling Th1 from Th2 cells", CYTOMETRY, "2026-03-09", "T Cell Group", "Harbour Building",
     {"PMR-1003": 50, "LSB-0201": 100, "LSB-0202": 200, "LSB-0102": 80, "LSB-0103": 80},
     {"Th1 cell": 3, "Th2 cell": 3}, "The cells were made permeable before T-bet and GATA3 were stained."),
    ("Monocytes and their subsets", CYTOMETRY, "2026-03-23", "Innate Immunity Group", "Hilltop Campus",
     {"TWA-14": 50, "TWA-16": 100, "TWA-DR": 200}, {"Classical monocyte": 3, "Non-classical monocyte": 2}, ""),
    ("Macrophages that swallow beads", MICROSCOPY, "2026-04-14", "Microscopy Club", "Riverside Annex",
     {"LSB-0068": 400, "TWA-DR": 200}, {"Macrophage": 4}, "The beads were 2 micrometres wide."),
    ("Sorting natural killer cells", SORTING, "2026-05-05", "Innate Immunity Group", "Hilltop Campus",
     {"PMR-1003": 50, "TWA-16": 100, "TWA-56": 200}, {"Natural killer cell": 4}, ""),
    ("Neutrophils in fresh and in stored blood", CYTOMETRY, "2026-05-26", "Cytometry Course", "Canal House",
     {"TWA-11B": 100, "TWA-66": 50}, {"Neutrophil": 6}, ""),
    ("Mast cells and basophils", CYTOMETRY, "2026-06-16", "Innate Immunity Group", "Garden Pavilion",
     {"TWA-117": 200, "TWA-123": 100, "LAB-3": 20}, {"Mast cell": 2, "Basophil": 3}, ""),
    ("Dendritic cells of both kinds", SORTING, "2026-09-08", "Innate Immunity Group", "Garden Pavilion",
     {"TWA-11C": 100, "TWA-DR": 200, "TWA-123": 100, "TWA-303": 80},
     {"Conventional dendritic cell": 3, "Plasmacytoid dendritic cell": 2}, ""),
    ("Follicular helper T cells and their B cells", MICROSCOPY, "2026-10-06", "Microscopy Club", "Riverside Annex",
     {"PMR-1004": 200, "PMR-1019": 100, "LAB-1": 20, "LAB-2": 40},
     {"Follicular helper T cell": 3, "B cell": 2}, ""),
    ("A second look at Th17 cells", SORTING, "2026-11-17", "T Cell Group", "Lakeside Centre",
     {"PMR-1004": 100, "LSB-0203": 200, "LSB-0104": 50}, {"Th17 cell": 4}, "Repeats a sort that failed in summer."),
]


@transaction.atomic
def load() -> int:
    """Fills an empty lab, and says how many records it made."""
    markers = {}
    for name, gene, others, place, about in MARKERS:
        markers[name] = Marker.objects.create(
            name=name, gene_symbol=gene, other_names=others, place=place, description=about)

    cells = {}
    for name, lineage, parent, carries, about in CELL_TYPES:
        cells[name] = CellType.objects.create(
            name=name, lineage=lineage, parent=cells.get(parent), description=about)
        cells[name].markers.set(markers[marker] for marker in carries.split())

    cytokines = {}
    for name, gene, acts_on, about in CYTOKINES:
        cytokines[name] = Cytokine.objects.create(name=name, gene_symbol=gene, description=about)
        cytokines[name].acts_on.set(cells[cell] for cell in acts_on)
    for stimulus, releases in SECRETIONS:
        for cell, names in releases.items():
            for name in names:
                Secretion.objects.create(
                    cell_type=cells[cell], cytokine=cytokines[name], stimulus=stimulus)

    suppliers = {name: Supplier.objects.create(name=name, website=website, contact_email=contact)
                 for name, website, contact in SUPPLIERS}
    antibodies = {}
    for number, clone, target, host, isotype, dye, concentration in ANTIBODIES:
        antibodies[number] = Antibody.objects.create(
            catalogue_number=number, clone=clone, target=markers[target], host=host,
            isotype=isotype, dye=dye, concentration=Decimal(concentration),
            supplier=suppliers.get(SOLD_BY.get(number.split("-")[0])))

    sites = {name: Site.objects.create(
        name=name, city=city, latitude=Decimal(latitude), longitude=Decimal(longitude))
        for name, city, latitude, longitude in SITES}
    teams = {name: Team.objects.create(name=name, site=sites[site]) for name, site in TEAMS}
    for number, (title, method, start, team, site, uses, contains, notes) in enumerate(EXPERIMENTS, 1):
        experiment = Experiment.objects.create(
            title=title, method=method, started_on=date.fromisoformat(start), team=teams[team],
            site=sites[site], notes=notes)
        for antibody, dilution in uses.items():
            Staining.objects.create(
                experiment=experiment, antibody=antibodies[antibody], dilution=dilution)
        kinds = [cell for cell, count in contains.items() for _ in range(count)]
        for i, cell in enumerate(kinds, 1):
            _sample(experiment, number, i, cells[cell])
    return sum(model.objects.count() for model in (
        Marker, CellType, Cytokine, Secretion, Supplier, Antibody, Site, Team, Experiment, Staining,
        Sample))


def _sample(experiment: Experiment, number: int, i: int, cell_type: CellType) -> None:
    """Numbers that look measured but follow from the position, so that they never change."""
    day = experiment.started_on + timedelta(days=i // 2)
    spread = (number * 37 + i * 53) % 100
    Sample.objects.create(
        code=f"S-{number:02}{i:02}", experiment=experiment, cell_type=cell_type, collected_on=day,
        million_cells=Decimal(150 + spread * 11) / 100, alive=Decimal(990 - spread * 2) / 10,
        frozen_at=make_aware(datetime.combine(day, time(16, i * 5))) if i % 3 == 0 else None)
