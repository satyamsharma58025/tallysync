# Extraction evaluation

The committed synthetic benchmark has 98 documents across 25 template keys. `npm run eval` scores the committed prediction snapshot as a fast CI check; it is not a measurement of live model accuracy.

Run the real Claude provider over the full benchmark with:

```sh
CLAUDE_API_KEY=... npm run eval:live
```

The command writes `eval/results/<date>.json`, including per-document and per-template field precision, recall and F1, input/output token counts, and estimated USD cost. Cost estimates default to USD 3 per million input tokens and USD 15 per million output tokens; override them with `CLAUDE_INPUT_USD_PER_MILLION` and `CLAUDE_OUTPUT_USD_PER_MILLION`. These estimates exclude provider-specific cached-token or other billing adjustments.

GitHub Actions runs live evaluation manually and nightly using the `CLAUDE_API_KEY` repository secret. Results are uploaded as artifacts and summarized in the workflow job summary. The workflow compares F1 to `live-baseline.json`, failing for any accepted template that drops by more than two points. The initial baseline is intentionally empty until an owner reviews a live run. Accept a reviewed dated report with:

```sh
npm run eval:accept-live -- YYYY-MM-DD
```

Commit the resulting baseline change. New templates without an accepted baseline are listed as unbaselined; they are not silently treated as having a measured score.
