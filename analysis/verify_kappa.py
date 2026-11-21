"""Independently verify a Second Coder certificate against an exported labels CSV."""
import argparse
import json
import math
import warnings
from pathlib import Path

import pandas as pd
from sklearn.metrics import cohen_kappa_score, confusion_matrix

DEFAULT_FIXTURE = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "export-sample"
PAIRS = {
    "nano~gold_independent": {},
    "nano~gold_adjudicated": {},
    "nano~auditor": {},
    "auditor~gold_independent": {},
    "nano~gold_independent@auto": {"nano_routing": "auto"},
}


def check(actual, expected, field):
    if actual != expected:
        raise ValueError(f"{field}: expected {expected!r}, found {actual!r}")


def check_number(actual, expected, field):
    if expected is None or math.isnan(expected):
        check(actual, None, field)
    else:
        if type(actual) not in (float, int):
            raise ValueError(f"{field}: expected a JSON number, found {actual!r}")
        if not math.isclose(actual, expected, abs_tol=1e-9, rel_tol=0):
            raise ValueError(f"{field}: expected {expected:.12g}, found {actual!r}")


def require_count(value, field):
    if type(value) is not int or value < 0:
        raise ValueError(f"{field}: expected a nonnegative JSON integer, found {value!r}")


def check_counts_matrix(actual, expected, field):
    if not isinstance(actual, list) or any(not isinstance(row, list) for row in actual):
        raise ValueError(f"{field}: expected a matrix of JSON arrays")
    for i, row in enumerate(actual):
        for j, value in enumerate(row):
            require_count(value, f"{field}[{i}][{j}]")
    check(actual, expected, field)


def sklearn_kappa(a, b):
    # With no variation sklearn reports NaN, which the certificate writes as JSON null.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        return cohen_kappa_score(a, b, replace_undefined_by=float("nan"))


def verify_pair(pair, a, b, codes, key):
    n = len(a)
    require_count(pair["n"], f"{key}.n")
    check(pair["n"], n, f"{key}.n")
    matrix = confusion_matrix(a, b, labels=codes)
    check(pair["confusion"]["labels"], codes, f"{key}.confusion.labels")
    check_counts_matrix(pair["confusion"]["matrix"], matrix.tolist(), f"{key}.confusion.matrix")
    if matrix.sum() != n:
        raise ValueError(f"{key}: labels outside the certificate's code list")

    po = float(matrix.trace()) / n
    pe = float(matrix.sum(axis=1) @ matrix.sum(axis=0)) / n**2
    kappa = sklearn_kappa(a, b)
    se = math.sqrt(po * (1 - po) / (n * (1 - pe)**2)) if not math.isnan(kappa) else None
    overall = dict(
        po=po, pe=pe, kappa=kappa, se=se,
        ciLow=max(-1, kappa - 1.96 * se) if se is not None else None,
        ciHigh=min(1, kappa + 1.96 * se) if se is not None else None,
    )
    for field, expected in overall.items():
        check_number(pair["overall"][field], expected, f"{key}.overall.{field}")

    check(set(pair["perCode"]), set(codes), f"{key}.perCode")
    eligible = []
    for code in codes:
        binary_a, binary_b = a == code, b == code
        pos_a, pos_b = int(binary_a.sum()), int(binary_b.sum())
        expected = sklearn_kappa(binary_a, binary_b)
        if pos_b >= 5 and not math.isnan(expected):
            eligible.append(expected)
        if not pos_a and not pos_b:
            flag = "absent"
        elif not pos_b:
            flag = "no_gold_instances"
        elif not pos_a:
            flag = "never_predicted"
        else:
            flag = "unstable" if pos_b < 5 else None
        block = pair["perCode"][code]
        for field, value in dict(n=n, posA=pos_a, posB=pos_b).items():
            require_count(block[field], f"{key}.perCode.{code}.{field}")
            check(block[field], value, f"{key}.perCode.{code}.{field}")
        check(block["flag"], flag, f"{key}.perCode.{code}.flag")
        check_number(block["kappa"], expected, f"{key}.perCode.{code}.kappa")
    macro = sum(eligible) / len(eligible) if eligible else None
    check_number(pair["macroKappa"], macro, f"{key}.macroKappa")
    return dict(pair=key, n=n, **overall)


def verify(labels_path, certificate_path):
    labels = pd.read_csv(labels_path, dtype=str, keep_default_na=False, encoding="utf-8")
    with Path(certificate_path).open(encoding="utf-8") as stream:
        certificate = json.load(stream)
    check(certificate["schema"], "second-coder.certificate/v1", "schema")
    check(certificate["ciMethod"], "cohen1960", "ciMethod")
    if labels["row_id"].eq("").any() or labels["row_id"].duplicated().any():
        raise ValueError("labels.csv requires distinct, nonempty row IDs")
    codes = certificate["codes"]
    if len(set(codes)) != len(codes) or not {"OTHER", "__INVALID__"}.issubset(codes):
        raise ValueError("certificate requires unique codes, including OTHER and __INVALID__")

    pairs = certificate["pairs"]
    if set(pairs) - set(PAIRS):
        raise ValueError(f"Unknown pairs: {', '.join(sorted(set(pairs) - set(PAIRS)))}")
    results = []
    for key, required_filters in PAIRS.items():
        a, b = key.split("@")[0].split("~")
        pair = pairs.get(key)
        if key in pairs:
            check(pair["a"], a, f"{key}.a")
            check(pair["b"], b, f"{key}.b")
            check(pair.get("filters", {}), required_filters, f"{key}.filters")

        matched = labels
        for field, value in required_filters.items():
            matched = matched[matched[field] == value]
        matched = matched[(matched[a] != "") & (matched[b] != "")]
        check(key in pairs, not matched.empty, f"{key}.present")
        if not matched.empty:
            results.append(verify_pair(pair, matched[a], matched[b], codes, key))
    return pd.DataFrame(results, columns=["pair", "n", "po", "pe", "kappa", "se", "ciLow", "ciHigh"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("labels", type=Path)
    parser.add_argument("certificate", type=Path)
    args = parser.parse_args()
    try:
        results = verify(args.labels, args.certificate)
    except (ValueError, KeyError, TypeError, OSError) as error:
        parser.exit(1, f"Verification failed: {error}\n")
    print(results[["pair", "n", "kappa", "se", "ciLow", "ciHigh"]].to_string(
        index=False, na_rep="null", float_format=lambda value: f"{value:.9f}",
    ))


if __name__ == "__main__":
    main()
