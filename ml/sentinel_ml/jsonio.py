"""Strict JSON for manifests and reports.

Metrics are undefined on some splits (for example PR-AUC with no positive cases) and come out
as NaN. Python's ``json`` writes that as a bare ``NaN``, which is not valid JSON and is rejected
by PostgreSQL ``jsonb``. Undefined numbers are written as ``null`` instead.
"""

from __future__ import annotations

import json
import math
from typing import Any


def finite(value: Any) -> Any:
    """Replace NaN and infinities with None, recursively (also NumPy scalars)."""
    if isinstance(value, dict):
        return {k: finite(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [finite(v) for v in value]
    if hasattr(value, "item") and not isinstance(value, str | bytes):
        try:
            value = value.item()
        except (TypeError, ValueError):
            return value
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def dumps(value: Any, **kwargs: Any) -> str:
    """``json.dumps`` that never emits NaN or Infinity."""
    return json.dumps(finite(value), allow_nan=False, **kwargs)
