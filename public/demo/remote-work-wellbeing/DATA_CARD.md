# SYNTHETIC — Remote Work Wellbeing

This English-language survey dataset is fully synthetic and fictional. It contains 240 responses generated with Firebase AI Logic. Models used in generation and repair were gemini-3.5-flash-lite. See `generation.json` for the model, attempts, and latency of each call.

A seeded grid varied the primary factor, optional secondary factor, persona, style, and length. Each chunk requested up to 20 responses. Length checks and word 3-shingle Jaccard screening filtered candidates, followed by one repair request for any rejected or missing specs in each chunk. The dataset has 0 missing rows against a target of 240. The exported responses were shuffled with seed 20261119.

The labels in `intended.csv` record the generator's intended codes from the input specs.

The quotas and language styles were designed for a demonstration. They cannot establish the prevalence of real experiences, and a model response may still express a different primary factor than intended.

## Gold reference labels

The 60 rows in `gold.csv` were sampled with seed 20261119. An AI reference coder labeled the 60 demo reference rows blind to Nano and the generator intent, using only the response text and codebook. The author reviewed and accepted the labels.

The demo's reference κ measures agreement between models. To estimate human inter-coder reliability, use an independently human-labeled gold sample.

License `Apache-2.0`, matching the repository.
