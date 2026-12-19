# Semantic Atlas workspace

Open `/semantic-atlas` to explore six views of the aligned starter sample. The controls select a target, a comparison set of up to five words, a period range and a projection method. The timeline plays discrete periods at the selected speed. The workspace supports browser fullscreen where available.

- **Semantic trajectories** overlays target positions from a jointly fitted projection.
- **Semantic neighborhoods** ranks the selected period's neighbors by cosine similarity.
- **Radial relationships** compares current, persistent, gained and lost neighbors.
- **Historical chord** shows semantic overlap and sentence-window collocation links.
- **Shared projection** displays the selected period's targets and neighbors in PCA or UMAP space.
- **Contextual usage** calculates the sentence-window distribution on demand. It is a collocation-based view and does not assign sense clusters.

Select a point or relationship to inspect source evidence. The URL records the word, comparison set, mode, period, range, projection and inspected term. Browser back and forward restore the selection. Use SVG or PNG to download the displayed chart.

Shared coordinates require a matching cached projection for every selected target. Build or refresh one with `make projections-sample`. Words outside the cached targets can still use their word-local trajectory, which is labeled separately. Coordinates from different word-local projections cannot be compared. Projection distances are exploratory and do not measure semantic displacement in the original aligned vectors.
