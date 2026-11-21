# Pre-flight storage

Firestore prompt versions are immutable history. The active routing threshold comes from the local Dexie prompt version. Dexie migration v3 recalibrates local versions from stored validation metrics. Versions already synced to Firestore retain the threshold recorded at the time of sync.

Firestore accepts only numbers for `routePooledAcc`, so writers omit that field when pooled accuracy is undefined. Writers serialize undefined validation κ as `valKappa: null`.

Any deletion workflow must delete child documents before their parents. Firestore deletes do not cascade. This applies to compile report iterations and synthetic set examples.

## Demo recording

Run pre-flight with Nano ready in the demo project. Download `compile_report.json` from Export and add the `recording` object with `chromeVersion`, `onDeviceModel`, `machine`, and `notes`. Save the annotated file at `public/demo/remote-work-wellbeing/compile_report.json`. A portable calibration requires an on-device report and the same codebook hash. Calibration is stored locally with its prompt version and leaves live reports and their sync jobs intact.
