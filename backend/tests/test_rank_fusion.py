"""FR-024 / AL-223: Reciprocal Rank Fusion."""
import pytest

from backend.app.services.rank_fusion import reciprocal_rank_fusion


def test_single_list_keeps_its_order():
    assert [item for item, _ in reciprocal_rank_fusion([["a", "b", "c"]])] == ["a", "b", "c"]


def test_score_is_one_over_k_plus_rank():
    assert reciprocal_rank_fusion([["a"]], k=60) == [("a", pytest.approx(1 / 61))]


def test_item_in_both_lists_wins():
    fused = reciprocal_rank_fusion([["a", "b"], ["c", "b"]])
    assert fused[0] == ("b", pytest.approx(2 / 62))


def test_equal_scores_are_ordered_by_id():
    assert [item for item, _ in reciprocal_rank_fusion([["z"], ["a"]])] == ["a", "z"]


def test_empty_input():
    assert reciprocal_rank_fusion([]) == []
    assert reciprocal_rank_fusion([[], []]) == []


def test_duplicate_in_one_list_counts_once():
    assert reciprocal_rank_fusion([["a", "a", "b"]], k=60) == [
        ("a", pytest.approx(1 / 61)),
        ("b", pytest.approx(1 / 62)),
    ]


def test_negative_k_is_rejected():
    with pytest.raises(ValueError):
        reciprocal_rank_fusion([["a"]], k=-1)
