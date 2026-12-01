"""PSI on hand-computed cases."""

from __future__ import annotations

import math

import pytest

from sentinel.inference.drift import EPSILON, bin_proportions, classify, psi


def test_bins_follow_training_rule() -> None:
    # edges are inner cut points; a value equal to an edge goes to the right-hand bin
    assert bin_proportions([0, 1, 1, 2, 5], [1.0, 3.0]) == [0.2, 0.6, 0.2]
    assert bin_proportions([], [1.0]) == [0.0, 0.0]


def test_identical_distributions_have_zero_psi() -> None:
    assert psi([0.25, 0.25, 0.5], [0.25, 0.25, 0.5]) == pytest.approx(0.0)


def test_hand_computed_psi() -> None:
    expected, actual = [0.5, 0.5], [0.8, 0.2]
    by_hand = (0.8 - 0.5) * math.log(0.8 / 0.5) + (0.2 - 0.5) * math.log(0.2 / 0.5)
    assert psi(expected, actual) == pytest.approx(by_hand)
    assert psi(expected, actual) == pytest.approx(0.4159, abs=1e-4)


def test_empty_bins_are_floored() -> None:
    value = psi([0.5, 0.5], [1.0, 0.0])
    assert math.isfinite(value)
    assert value == pytest.approx(
        (1.0 - 0.5) * math.log(1.0 / 0.5) + (EPSILON - 0.5) * math.log(EPSILON / 0.5)
    )


@pytest.mark.parametrize(
    ("value", "label"),
    [
        (0.0, "stable"),
        (0.099, "stable"),
        (0.1, "moderate"),
        (0.249, "moderate"),
        (0.25, "significant"),
    ],
)
def test_classification_thresholds(value: float, label: str) -> None:
    assert classify(value) == label


def test_mismatched_bins_raise() -> None:
    with pytest.raises(ValueError):
        psi([0.5, 0.5], [1.0])
