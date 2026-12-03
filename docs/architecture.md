# Architecture

Lexicon Atlas uses a Next.js research interface, a Go standard-library API, and offline Python corpus and model builders. Services read local starter artifacts; they do not download or retrain corpus data at request time.

```text
PG-19 public metadata and text objects
                 │
                 ▼
       scripts/build_starter.py
   ┌─────────────┴────────────┐
   │                          │
immutable raw files     sparse lexical artifact
data/raw/pg19/          data/processed/starter.json
                 ┌────────────┴─────────────┐
                 ▼                          ▼
           Go read-only API            Next.js routes
          corpus, words, search       words, semantics,
        semantic and collocations    collocations, evidence
                 └────────────┬─────────────┘
                              ▼
                research interface + evidence
```

The routes cache parsed corpus and semantic artifacts by file modification time. A word request returns its period series, denominators, document prevalence, and bounded passages. Phrase evidence and sentence-window collocations are found by scanning the selected local source texts on demand. Large corpus files stay on the server and are not sent to the browser.

Raw text, corpus artifacts, and model outputs remain local and ignored by Git. Package dependency state is managed in the root pnpm workspace and `uv.lock`. The Next API routes provide a self-contained local mode; setting `LEXICON_API_URL` proxies corpus requests through the Go service. The Go API listens on `127.0.0.1:8080` by default and accepts `LEXICON_DATA_DIR` to select the data root.
