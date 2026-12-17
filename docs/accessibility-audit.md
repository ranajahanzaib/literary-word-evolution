# Accessibility and responsive audit

Reviewed on 2026-12-16 against WCAG 2.2 levels A and AA. The repeatable browser audit uses axe on the production build in both themes. It covers the dashboard, guided exploration, word workspace, comparison, semantic atlas, vocabulary, concordance, author and book indexes and detail pages, corpus, research, methodology, and settings. Representative detail pages use the bundled starter data.

## Verification

Build the application with `pnpm build`, then run:

```sh
LEXICON_DATA_DIR="$PWD/data" pnpm exec playwright test apps/web/e2e/accessibility-audit.spec.ts
```

The audit checks automated WCAG rules, keyboard access to the skip link, mobile navigation, search and chart data, and document width at 390, 768, 1024, 1440 and 1920 pixels. The viewport check permits one pixel of rounding. Scrollable tables and charts retain their own scroll regions. The browser workflow also checks interactive chart selection and exports.

## Findings and changes

- Adjusted text and control contrast in both themes, including heatmap values and source links.
- Exposed interactive charts as groups so their controls remain available to assistive technology. Accessible names for controls now include their visible labels.
- Added keyboard access and labels to scrollable corpus and comparison regions. Fixed narrow layouts for search, navigation actions, period controls, export actions, long fingerprints and chart data.
- Reviewed the chart alternatives below. Tables are available alongside the visualization or in a labeled disclosure.

| Visualization | Tabular alternative |
| --- | --- |
| Dashboard and word frequency | Frequency values by period, including counts and denominators |
| Frequency comparison and coverage | Period support and frequency tables |
| Frequency ridgelines | Per-book frequency tables |
| Semantic overlap and collocations | Pairwise overlap and collocation tables |
| Semantic constellation and chord | Neighbor and relationship tables |
| Semantic drift and contextual timeline | Transition and contextual prevalence tables |
| Vocabulary heatmap, scatter, persistence and hierarchy | Heatmap values and chart data disclosures |
| Corpus composition and publication charts | Book contribution, period coverage and composition tables |

## Limits

Automated rules cannot establish complete WCAG conformance. The audit covers representative loaded states and Chromium; it does not replace screen reader testing, user research, or manual review of every possible data state and browser. Review keyboard order, zoom and assistive technology behavior when changing interactive views.
