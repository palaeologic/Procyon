"""Words made from labels."""

import unittest

from release.sentences import an, listed


class WordTests(unittest.TestCase):
    def test_the_sound_decides_between_a_and_an(self) -> None:
        for name in ("antibody", "Order", "uncle", "uninfected cell", "unidentified cell",
                     "NK cell", "MHC molecule", "mRNA", "IL-2 receptor", "8-cell stage"):
            self.assertEqual(an(name), f"an {name}")
        for name in ("T cell", "User", "unit", "unicellular organism", "Eukaryote", "UV lamp",
                     "urine sample", "ubiquitin", "one-time code", "MAIT cell", "Marker",
                     "monocyte", "Staining", "CD4 T cell", "7-day culture"):
            self.assertEqual(an(name), f"a {name}")

    def test_a_long_list_ends_with_how_many_more_there_are(self) -> None:
        self.assertEqual(listed(["A"]), "A")
        self.assertEqual(listed(["A", "B", "C"], "or"), "A, B or C")
        self.assertTrue(listed([str(i) for i in range(20)]).endswith("10, 11 and 8 more"))


if __name__ == "__main__":
    unittest.main()
