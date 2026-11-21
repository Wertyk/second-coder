# Verify a reliability export

The analysis project uses uv and Python 3.15.2. Download `labels.csv` and `certificate.json` for the same project state from **Export**. Include the response text only if you need it for your own work. The verifier uses the label columns.

`row_id` preserves IDs from the selected import column. When no ID is available, it uses the 1-based `ordinal` of the original CSV data row. Blank responses can leave gaps in the ordinal sequence.

From the repository's `second-coder/` directory, run three commands. Replace the paths with the names of your downloaded files.

```sh
cd analysis
uv sync --locked
uv run --locked python verify_kappa.py /path/to/labels.csv /path/to/certificate.json
```

The verifier prints the pairwise sample sizes, Cohen’s κ, standard errors, and confidence intervals. A mismatch gives a nonzero exit code and identifies the failing field.

To run the notebook with your files, set `LABELS_CSV` and `CERTIFICATE_JSON` to their absolute paths. When both variables are unset, the notebook checks the repository fixture.

```sh
uv run --locked jupyter nbconvert --to notebook --execute verify_kappa.ipynb --output /tmp/verify-kappa.executed.ipynb
```
