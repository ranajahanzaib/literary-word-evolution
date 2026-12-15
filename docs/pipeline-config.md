# Pipeline configuration

The TOML files in `configs/` record repeatable Make target sequences and their
parameters. Python 3.12 or later and Make are required. The targets retain their
existing dependency checks, artifact paths, and research run logging.

| Preset | Work performed |
| --- | --- |
| `configs/starter.toml` | Build the starter corpus, train embeddings, and compute semantic and distributional outputs. |
| `configs/full-corpus.toml` | Ingest PG-19, build statistics and concordance, and prepare the embedding profile. |
| `configs/full-training.toml` | Run the full-corpus pipeline and train resumable embeddings. |

Validate and preview a preset without running the pipeline.

```sh
make pipeline-check
make pipeline-check PIPELINE_CONFIG=configs/full-corpus.toml
```

Run a preset with the normal project dependencies installed.

```sh
make pipeline
make pipeline PIPELINE_CONFIG=configs/full-training.toml
```

The equivalent direct command is `python3 scripts/run_pipeline.py CONFIG`.
Use `--dry-run` to preview commands. Stages run in order and stop on the first
failure. Full-corpus downloads and training can require substantial disk space
and runtime.

## Edit a preset

Copy an existing file and retain `version = 1`, a description, and a nonempty
`targets` list. Supported targets are `data-sample`, `train-sample`,
`semantic-sample`, `distributional-sample`, `data-full`, and `train-full`.
The optional `[variables]` table accepts `STARTER_ARGS`,
`FULL_STATISTICS_ARGS`, `FULL_CONCORDANCE_ARGS`, and `FULL_TRAINING_ARGS`.
Values are Make argument strings and are expanded by the Make recipes, so use
only trusted presets. Consult the corresponding script's `--help` for options.
`train-full` already runs `data-full` as a prerequisite in its recipe.
