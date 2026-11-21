"""Generate the TypeScript reliability contract using scikit-learn."""
import argparse
import hashlib
import json
import math
import warnings
from pathlib import Path

import numpy as np
from sklearn.metrics import cohen_kappa_score, confusion_matrix

HERE = Path(__file__).resolve().parent
LABELS = ["A", "B", "C", "OTHER", "__INVALID__"]


def score(a, b):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        kappa = cohen_kappa_score(a, b, replace_undefined_by=float("nan")) if a else math.nan
    return None if math.isnan(kappa) else kappa


def metrics(a, b, labels):
    n = len(a)
    po = sum(x == y for x, y in zip(a, b, strict=True)) / n if n else None
    pe = sum(a.count(code) * b.count(code) for code in labels) / n**2 if n else None
    kappa = score(a, b)
    se = math.sqrt(po * (1 - po) / (n * (1 - pe)**2)) if kappa is not None else None
    return dict(po=po, pe=pe, kappa=kappa, se=se,
                ciLow=max(-1, kappa - 1.96 * se) if se is not None else None,
                ciHigh=min(1, kappa + 1.96 * se) if se is not None else None)


def case(name, a, b):
    n = len(a)
    per_code = {}
    for code in LABELS:
        flags = []
        pos_a, pos_b = a.count(code), b.count(code)
        if not pos_a and not pos_b:
            flags.append("absent")
        elif not pos_b:
            flags.append("no_gold_instances")
        elif not pos_a:
            flags.append("never_predicted")
        if pos_b < 5:
            flags.append("unstable")
        per_code[code] = dict(n=n, posA=pos_a, posB=pos_b, flags=flags, flag=flags[0] if flags else None,
                              **metrics([x == code for x in a], [x == code for x in b], [False, True]))
    eligible = [m["kappa"] for m in per_code.values() if m["posB"] >= 5 and m["kappa"] is not None]
    confusion = confusion_matrix(a, b, labels=LABELS) if n else np.zeros((len(LABELS), len(LABELS)), dtype=int)
    return dict(name=name, a=a, b=b, n=n, overall=metrics(a, b, LABELS),
                perCode=per_code, macroKappa=sum(eligible) / len(eligible) if eligible else None,
                confusion=dict(labels=LABELS, matrix=confusion.tolist()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    cases = [
        case("multiclass with invalid and OTHER", ["A", "B", "C", "__INVALID__", "A", "OTHER"],
             ["A", "B", "A", "C", "B", "OTHER"]),
        case("perfect agreement and absent codes", ["A", "B"] * 5, ["A", "B"] * 5),
        case("no variation", ["A"] * 5, ["A"] * 5),
        case("zero gold support and never predicted", ["A", "C", "C", "OTHER"], ["A", "B", "B", "OTHER"]),
        case("small n with clipped CI", ["A", "B"], ["A", "A"]),
        case("systematic disagreement", ["A", "A", "B", "B"], ["B", "B", "A", "A"]),
        case("empty sample", [], []),
        case("demo-sized n=60", ["A", "A", "A", "B", "C", "OTHER"] * 10,
             ["A", "A", "B", "B", "C", "OTHER", "A", "A", "B", "C"] * 6),
    ]
    sources = ("make_kappa_golden.py", "pyproject.toml", ".python-version", "uv.lock")
    hashes = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in sources}
    fixture = HERE.parent / "tests" / "fixtures" / "kappa-golden.json"
    content = json.dumps(dict(sources=hashes, cases=cases), indent=2, allow_nan=False) + "\n"
    if args.check:
        if fixture.read_text(encoding="utf-8") != content:
            parser.exit(1, "Kappa golden fixture is stale. Run pnpm kappa:golden.\n")
        print("Kappa golden fixture matches scikit-learn.")
    else:
        fixture.write_text(content, encoding="utf-8")


if __name__ == "__main__":
    main()
