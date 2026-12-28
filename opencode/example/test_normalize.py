import unittest

from example.normalize import normalize_label


class NormalizeLabelTests(unittest.TestCase):
    def test_collapses_internal_whitespace(self):
        self.assertEqual(normalize_label("alpha   beta"), "alpha beta")

    def test_regression_strips_and_lowercases(self):
        # Regression: mixed case and surrounding space must not survive.
        self.assertEqual(normalize_label("  Alpha Beta  "), "alpha beta")


if __name__ == "__main__":
    unittest.main()
