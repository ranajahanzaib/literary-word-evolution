import unittest

from research.embeddings.train import adaptive_periods


def make_dataset(rows):
    return {"dataset": {"books": [
        {"id": str(index), "year": year, "tokens": tokens}
        for index, (year, tokens) in enumerate(rows)
    ]}}


class AdaptivePeriodsTest(unittest.TestCase):
    def test_merge_adjacent_centuries_to_minimum_support(self):
        dataset = make_dataset([(1410, 30), (1510, 40), (1610, 50), (1620, 60), (1710, 70), (1720, 80)])
        periods = adaptive_periods(dataset, minimum_books=2, minimum_tokens=100)

        self.assertEqual(
            [(item["period"], item["source_centuries"], item["book_count"], item["tokens"])
             for item in periods],
            [("1400-1699", [1400, 1500, 1600], 4, 180), ("1700-1799", [1700], 2, 150)],
        )

    def test_merge_underfilled_final_group_backwards(self):
        dataset = make_dataset([(1410, 60), (1420, 60), (1510, 20)])
        periods = adaptive_periods(dataset, minimum_books=2, minimum_tokens=100)

        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["source_centuries"], [1400, 1500])
        self.assertEqual(periods[0]["book_count"], 3)

    def test_keep_whole_corpus_when_threshold_is_unreachable(self):
        dataset = make_dataset([(1410, 20), (1610, 30)])
        periods = adaptive_periods(dataset, minimum_books=5, minimum_tokens=100)

        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["source_centuries"], [1400, 1600])
        self.assertEqual(periods[0]["tokens"], 50)
