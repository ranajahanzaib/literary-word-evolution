import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { authorAggregates, periodForYear } from "../author-analysis";
import { AuthorCollocations } from "../author-collocations";
import { corpusDataPath } from "../data-path";
import { loadStarter } from "../starter-data";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const ids = params.getAll("author");
  const word = (params.get("word") ?? "").trim().toLocaleLowerCase();
  const period = params.get("period") || null;
  const window = Number(params.get("window") ?? 4);
  const limit = Number(params.get("limit") ?? 12);
  if (
    ids.length < 1 ||
    ids.length > 4 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^author-[a-f0-9]{16}$/.test(id))
  ) {
    return json({ error: "Provide one to four distinct catalog author IDs." }, 400);
  }
  if (!/^[\p{L}]+(?:['’][\p{L}]+)*(?:-[\p{L}]+)*$/u.test(word) || word.length > 100) {
    return json({ error: "Enter a single indexed word." }, 400);
  }
  if (
    !Number.isInteger(window) || window < 1 || window > 20 ||
    !Number.isInteger(limit) || limit < 1 || limit > 50
  ) {
    return json({ error: "Window must be 1–20 and limit must be 1–50." }, 400);
  }

  try {
    const data = await loadStarter();
    if (!Object.hasOwn(data.document_counts, word)) {
      return json({ error: "This word is not indexed in the current sample." }, 404);
    }
    const counts = data.document_counts[word];
    if (!Array.isArray(counts) || counts.length !== data.dataset.books.length) {
      return json({ error: "Per-book word counts are unavailable." }, 503);
    }
    if (!data.dataset.bibliographic_metadata_sha256) {
      return json({ error: "Catalog author metadata is unavailable." }, 503);
    }
    if (period && !data.periods.some((entry) => entry.period === period)) {
      return json({ error: "This publication period is not in the sample." }, 400);
    }
    const authors = authorAggregates(data);
    const selected = ids.map((id) => authors.find((author) => author.id === id));
    if (selected.some((author) => !author)) {
      return json({ error: "Catalog author not found." }, 404);
    }

    const width = data.dataset.frequency_period_width_years ?? 100;
    const rows = selected.map((author) => {
      const indexes = author!.indexes.filter(
        (index) => !period || periodForYear(data.dataset.books[index].year, width) === period,
      );
      return {
        id: author!.id,
        name: author!.name,
        indexes,
        analysis: new AuthorCollocations(word, window),
      };
    });
    const indexes = new Set(rows.flatMap((row) => row.indexes));
    if (indexes.size > 500) {
      return json({ error: "The selected sample exceeds the 500-book analysis limit." }, 422);
    }

    for (const index of indexes) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      const book = data.dataset.books[index];
      const raw = await readFile(corpusDataPath("raw", "pg19", book.split, `${book.id}.txt`));
      if (createHash("sha256").update(raw).digest("hex") !== book.sha256) {
        return json({ error: "A source text failed its checksum verification." }, 503);
      }
      const source = raw.toString("utf8");
      for (const row of rows) {
        if (row.indexes.includes(index)) row.analysis.addBook(book, source);
      }
    }

    return json({
      word,
      period,
      window,
      limit,
      authors: rows.map((row) => {
        const books = row.indexes.map((index) => data.dataset.books[index]);
        const tokens = books.reduce((sum, book) => sum + book.tokens, 0);
        const count = row.indexes.reduce((sum, index) => sum + counts[index], 0);
        const analysis = row.analysis.results(limit);
        const otherRows = rows.filter((other) => other.id !== row.id);
        const collocations = analysis.collocations.map((item) => {
          const baseline = otherRows.reduce((sum, other) => {
            const count = other.analysis.pairCount(item.word);
            return { pairs: sum.pairs + count.pairs, sentences: sum.sentences + count.sentences };
          }, { pairs: 0, sentences: 0 });
          const rate = (item.cooccurrence_sentences + 0.5) / (analysis.sentences + 1);
          const baselineRate = (baseline.pairs + 0.5) / (baseline.sentences + 1);
          return {
            ...item,
            relative_log2_rate: baseline.sentences ? Math.log2(rate / baselineRate) : null,
          };
        });
        return {
          id: row.id,
          name: row.name,
          books: books.length,
          tokens,
          count,
          books_containing: row.indexes.filter((index) => counts[index] > 0).length,
          per_million: tokens ? count * 1_000_000 / tokens : null,
          ...analysis,
          collocations,
        };
      }),
      provenance: {
        dataset_fingerprint: data.dataset.dataset_fingerprint,
        method: "Rates use eligible tokens per author. Collocations use sentence-level normalized PMI within the token window, with at least two co-occurrence sentences. Relative rates use a 0.5-sentence prior against pooled other selected authors. Co-authored books count in full for each listed author.",
        scope: "Observed cataloged sample only. Normalization adjusts for volume; it does not remove differences in genre, period or book selection.",
      },
    });
  } catch {
    return json({ error: "Author comparison source data is unavailable." }, 503);
  }
}
