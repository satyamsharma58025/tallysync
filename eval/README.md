# Extraction evaluation

The benchmark contains 20 synthetic, anonymized invoice, receipt and generic-table documents with expected JSON. `predictions.json` contains the current field-level prediction snapshot. `npm run eval` scores exact field paths and values using micro precision, recall and F1, then fails if F1 is more than two percentage points below `baseline.json`.

To evaluate a new extraction build, replace the prediction snapshot with provider output keyed by the golden case IDs and run the same command. Keep the synthetic documents and expected values independent of predictions; never add real personal or financial data.
