"""Population Stability Index against the training bins stored in a model manifest.

PSI = Σ (actual_i - expected_i) · ln(actual_i / expected_i) over the same bins. Empty bins
are floored at a small epsilon so the logarithm stays finite.

Interpretation (docs/MODEL_EVALUATION.md §6): < 0.1 stable, 0.1-0.25 moderate,
> 0.25 significant. Drift means the *data* changed — it is not proof that the model got
worse; that needs analyst outcomes.
"""

from __future__ import annotations

import bisect
import math
from collections.abc import Iterable, Sequence

EPSILON = 1e-4
MODERATE = 0.1
SIGNIFICANT = 0.25


def bin_proportions(values: Iterable[float], edges: Sequence[float]) -> list[float]:
    """Share of ``values`` in each bin; ``edges`` are the inner cut points (k edges = k+1 bins).

    Uses the same rule as training (``searchsorted(..., side="right")``).
    """
    counts = [0] * (len(edges) + 1)
    total = 0
    for v in values:
        counts[bisect.bisect_right(edges, v)] += 1
        total += 1
    return [c / total for c in counts] if total else [0.0] * len(counts)


def psi(expected: Sequence[float], actual: Sequence[float]) -> float:
    if len(expected) != len(actual):
        raise ValueError("expected and actual must have the same number of bins")
    total = 0.0
    for e, a in zip(expected, actual, strict=True):
        e, a = max(e, EPSILON), max(a, EPSILON)
        total += (a - e) * math.log(a / e)
    return total


def classify(value: float) -> str:
    if value >= SIGNIFICANT:
        return "significant"
    if value >= MODERATE:
        return "moderate"
    return "stable"
