"""Exercise the verifier CLI with malformed and altered certificates."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

FIXTURE = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "export-sample"
PAIR = "nano~gold_independent"
AUTO_PAIR = f"{PAIR}@auto"


@pytest.mark.parametrize(
    ("path", "value", "message"),
    [
        ((PAIR, "confusion", "matrix", 4, 3), True, "confusion.matrix[4][3]: expected a nonnegative JSON integer"),
        ((PAIR, "confusion", "matrix", 4, 3), 1.0, "expected a nonnegative JSON integer"),
        ((PAIR, "n"), 59, f"{PAIR}.n: expected 60, found 59"),
        ((PAIR, "n"), 60.0, f"{PAIR}.n: expected a nonnegative JSON integer"),
        ((PAIR, "perCode", "AA", "n"), 60.0, "perCode.AA.n: expected a nonnegative JSON integer"),
        ((PAIR, "perCode", "AA", "posA"), -1, "perCode.AA.posA: expected a nonnegative JSON integer"),
        ((PAIR, "perCode", "AA", "posB"), True, "perCode.AA.posB: expected a nonnegative JSON integer"),
        ((PAIR, "overall", "kappa"), 0.123, f"{PAIR}.overall.kappa: expected"),
        ((PAIR, "overall", "se"), False, "overall.se: expected a JSON number"),
        ((PAIR, "overall", "ciLow"), True, "overall.ciLow: expected a JSON number"),
        ((PAIR, "overall", "ciHigh"), True, "overall.ciHigh: expected a JSON number"),
        ((AUTO_PAIR, "filters"), {"nano_routing": "review"}, f"{AUTO_PAIR}.filters: expected"),
        ((AUTO_PAIR,), None, f"{AUTO_PAIR}.present: expected True, found False"),
    ],
    ids=["bool-cell", "float-cell", "changed-n", "float-n", "float-per-code-n", "negative-pos-a", "bool-pos-b",
         "changed-kappa", "bool-se", "bool-ci-low", "bool-ci-high", "wrong-filter", "missing-pair"],
)
def test_verifier_rejects_tampered_certificate(tmp_path, path, value, message):
    certificate = json.loads((FIXTURE / "certificate.json").read_text(encoding="utf-8"))
    parent = certificate["pairs"]
    for key in path[:-1]:
        parent = parent[key]
    if value is None:
        del parent[path[-1]]
    else:
        parent[path[-1]] = value
    tampered = tmp_path / "certificate.json"
    tampered.write_text(json.dumps(certificate), encoding="utf-8")
    result = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("verify_kappa.py")), str(FIXTURE / "labels.csv"), str(tampered)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0
    assert message in result.stderr
