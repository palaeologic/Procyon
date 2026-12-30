"""Words made from labels."""

import unittest

from release.rules import Rule
from release.sentences import IS_A, NOTHING, Wording, an, listed


class WordTests(unittest.TestCase):
    def test_the_sound_decides_between_a_and_an(self) -> None:
        for name in ("antibody", "Order", "uncle", "uninfected cell", "unidentified cell",
                     "NK cell", "MHC molecule", "mRNA", "IL-2 receptor", "8-cell stage"):
            self.assertEqual(an(name), f"an {name}")
        for name in ("T cell", "User", "unit", "unicellular organism", "Eukaryote", "UV lamp",
                     "urine sample", "ubiquitin", "one-time code", "MAIT cell", "Marker",
                     "monocyte", "Staining", "CD4 T cell", "7-day culture"):
            self.assertEqual(an(name), f"a {name}")

    def test_a_label_without_a_verb_gets_one(self) -> None:
        def told(label: str) -> str:
            rule = Rule("", ((0, "link", 1), (1, "link", 2)), (0, "link", 2))
            return Wording(lambda _: label, ()).sentence(rule).partition(" then A ")[2][:-3]

        for label in ("part of", "Temporal part of", "located in", "Secreted by", "in taxon",
                      "adjacent to", "homologous to", "causally influenced by"):
            self.assertEqual(told(label), f"is {label[0].lower()}{label[1:]}")
        for label in ("has part", "is part of", "Occurs in", "consists of", "Expresses",
                      "recorded receptor link", "belong to", "regulates activity of",
                      "directly regulates activity of", "isPartOf", "p"):
            self.assertEqual(told(label), label if label == "p" else label[0].lower() + label[1:])

    def test_what_nothing_can_be(self) -> None:
        rule = Rule("", ((0, "located in", 1), (0, IS_A, "Region")), (0, IS_A, NOTHING))
        self.assertEqual(Wording(str, ()).sentence(rule),
                         "Nothing is located in something and is a Region.")

    def test_a_long_list_ends_with_how_many_more_there_are(self) -> None:
        self.assertEqual(listed(["A"]), "A")
        self.assertEqual(listed(["A", "B", "C"], "or"), "A, B or C")
        self.assertTrue(listed([str(i) for i in range(20)]).endswith("10, 11 and 8 more"))


if __name__ == "__main__":
    unittest.main()
