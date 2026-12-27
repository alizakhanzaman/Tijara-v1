# AI accuracy evaluation — run 2026-12-27 — model gemini-3.5-flash-lite

| NF ID | Metric | English | Urdu | Roman Urdu | Overall | Target | Pass/Fail |
|---|---|---|---|---|---|---|---|
| NF-09 | Top-1 correct (in-catalogue mentions) | 98.0% | 98.0% | 100.0% | 98.7% | >= 90% each language | Pass |
| NF-09 | False matches (not-in-catalogue mentions) | 0/10 | 1/10 | 0/10 | 1/30 (3.3%) | <= 5% | Pass |

Test sets: scripts/eval-data/ts1..ts4 (label status: REVIEWED - every label checked by a team member (TS1-TS4-label-review-REVIEWED.xlsx); 0 label(s) corrected). Details: eval-results-2026-12-27-partial-ts2-heldout.json
