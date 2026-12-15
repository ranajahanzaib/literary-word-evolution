import type { StarterBook, StarterData } from "./starter-data";

type AuthorAggregate = { id: string; name: string; indexes: number[] };

export type AuthorSummary = {
  id: string;
  name: string;
  books: StarterBook[];
  book_count: number;
  total_observed_tokens: number;
  vocabulary_size: number;
  mattr_1000: number | null;
  publication_distribution: { period: string; books: number; tokens: number }[];
};

export type AuthorPrevalence = {
  authors_containing: number;
  authors_sampled: number;
  proportion: number | null;
  status: string;
};

export function authorAggregates(data: StarterData): AuthorAggregate[] {
  const byId = new Map<string, AuthorAggregate>();
  data.dataset.books.forEach((book, index) => {
    for (const entry of book.authors ?? []) {
      if (entry.role !== "author") continue;
      const author = byId.get(entry.id) ?? {
        id: entry.id,
        name: entry.name,
        indexes: [],
      };
      if (!author.indexes.includes(index)) author.indexes.push(index);
      byId.set(entry.id, author);
    }
  });
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function periodForYear(year: number, width: number): string {
  const safeWidth = width > 0 ? width : 100;
  const start = Math.floor(year / safeWidth) * safeWidth;
  if (safeWidth === 1) return String(start);
  if (safeWidth === 10 || safeWidth === 100) return `${start}s`;
  return `${start}-${start + safeWidth - 1}`;
}

export function authorPrevalenceForTerm(
  data: StarterData,
  word: string,
  periods: string[],
): AuthorPrevalence {
  if (!data.dataset.bibliographic_metadata_sha256) {
    return {
      authors_containing: 0,
      authors_sampled: 0,
      proportion: null,
      status:
        "unavailable: bibliographic metadata is not attached to this profile",
    };
  }
  const counts = data.document_counts[word];
  if (!counts || counts.length !== data.dataset.books.length) {
    return {
      authors_containing: 0,
      authors_sampled: 0,
      proportion: null,
      status: "unavailable: per-book term counts are missing or inconsistent",
    };
  }
  const selectedPeriods = new Set(periods);
  const byAuthor = new Map<string, boolean>();
  const width = data.dataset.frequency_period_width_years ?? 100;
  data.dataset.books.forEach((book, index) => {
    if (!selectedPeriods.has(periodForYear(book.year, width))) return;
    for (const author of book.authors ?? []) {
      if (author.role !== "author" || !author.id) continue;
      byAuthor.set(
        author.id,
        Boolean(byAuthor.get(author.id)) || counts[index] > 0,
      );
    }
  });
  if (byAuthor.size === 0) {
    return {
      authors_containing: 0,
      authors_sampled: 0,
      proportion: null,
      status: "unavailable: no cataloged authors in the selected periods",
    };
  }
  const containing = [...byAuthor.values()].filter(Boolean).length;
  return {
    authors_containing: containing,
    authors_sampled: byAuthor.size,
    proportion: containing / byAuthor.size,
    status:
      "distinct catalog author roles across selected periods; coauthored books count for each listed author",
  };
}

export function authorSummaries(data: StarterData): AuthorSummary[] {
  const width = data.dataset.frequency_period_width_years ?? 100;
  return authorAggregates(data).map((author) => {
    const books = author.indexes.map((index) => data.dataset.books[index]);
    const tokenTotal = books.reduce((sum, book) => sum + book.tokens, 0);
    let vocabulary = 0;
    for (const counts of Object.values(data.document_counts ?? {})) {
      if (author.indexes.some((index) => (counts[index] ?? 0) > 0))
        vocabulary++;
    }
    const mattrValues = books.flatMap((book) =>
      typeof book.mattr_1000 === "number" ? [book.mattr_1000] : [],
    );
    const byPeriod = new Map<string, { books: number; tokens: number }>();
    for (const book of books) {
      const period = periodForYear(book.year, width);
      const row = byPeriod.get(period) ?? { books: 0, tokens: 0 };
      row.books++;
      row.tokens += book.tokens;
      byPeriod.set(period, row);
    }
    return {
      id: author.id,
      name: author.name,
      books,
      book_count: books.length,
      total_observed_tokens: tokenTotal,
      vocabulary_size: vocabulary,
      mattr_1000: mattrValues.length
        ? mattrValues.reduce((sum, value) => sum + value, 0) /
          mattrValues.length
        : null,
      publication_distribution: [...byPeriod]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([period, counts]) => ({ period, ...counts })),
    };
  });
}

export function authorDetail(data: StarterData, authorId: string) {
  const aggregates = authorAggregates(data);
  const target = aggregates.find((author) => author.id === authorId);
  if (!target) return null;
  const summary = authorSummaries(data).find(
    (author) => author.id === authorId,
  )!;
  const targetIndexes = new Set(target.indexes);
  const otherIndexes = data.dataset.books
    .map((_, index) => index)
    .filter((index) => !targetIndexes.has(index));
  const authorTokens = target.indexes.reduce(
    (sum, index) => sum + data.dataset.books[index].tokens,
    0,
  );
  const otherTokens = otherIndexes.reduce(
    (sum, index) => sum + data.dataset.books[index].tokens,
    0,
  );
  const priorStrength = 1000;
  const terms: {
    word: string;
    count: number;
    book_support: number;
    per_million: number;
    log_odds_z: number;
  }[] = [];
  for (const [word, counts] of Object.entries(data.document_counts ?? {})) {
    const count = target.indexes.reduce(
      (sum, index) => sum + (counts[index] ?? 0),
      0,
    );
    if (count < 5) continue;
    const bookSupport = target.indexes.reduce(
      (sum, index) => sum + ((counts[index] ?? 0) > 0 ? 1 : 0),
      0,
    );
    if (bookSupport < 2) continue;
    const otherCount = otherIndexes.reduce(
      (sum, index) => sum + (counts[index] ?? 0),
      0,
    );
    const pooled = count + otherCount;
    const alpha =
      (priorStrength * pooled) / Math.max(1, authorTokens + otherTokens);
    const alphaTotal = priorStrength;
    const delta =
      Math.log((count + alpha) / (authorTokens - count + alphaTotal - alpha)) -
      Math.log(
        (otherCount + alpha) / (otherTokens - otherCount + alphaTotal - alpha),
      );
    const z = delta / Math.sqrt(1 / (count + alpha) + 1 / (otherCount + alpha));
    terms.push({
      word,
      count,
      book_support: bookSupport,
      per_million: authorTokens ? (count * 1_000_000) / authorTokens : 0,
      log_odds_z: z,
    });
  }
  terms.sort(
    (a, b) =>
      b.log_odds_z - a.log_odds_z ||
      b.count - a.count ||
      a.word.localeCompare(b.word),
  );
  const vocabularyByAuthor = new Map(
    aggregates.map((author) => {
      const set = new Set<string>();
      for (const [word, counts] of Object.entries(data.document_counts ?? {})) {
        if (author.indexes.some((index) => (counts[index] ?? 0) > 0))
          set.add(word);
      }
      return [author.id, set] as const;
    }),
  );
  const targetVocabulary =
    vocabularyByAuthor.get(target.id) ?? new Set<string>();
  const sharedAuthors = aggregates
    .filter((author) => author.id !== target.id)
    .map((author) => {
      const other = vocabularyByAuthor.get(author.id) ?? new Set<string>();
      let shared = 0;
      for (const word of targetVocabulary) if (other.has(word)) shared++;
      const union = targetVocabulary.size + other.size - shared;
      return {
        id: author.id,
        name: author.name,
        shared_vocabulary_size: shared,
        jaccard: union ? shared / union : 0,
      };
    })
    .sort(
      (a, b) =>
        b.jaccard - a.jaccard ||
        b.shared_vocabulary_size - a.shared_vocabulary_size,
    )
    .slice(0, 10);
  return {
    author: summary,
    distinctive_vocabulary: terms.slice(0, 30),
    distinctive_method:
      "Smoothed log-odds z-score with a 1,000-token Dirichlet prior strength; terms need at least five occurrences across at least two sampled books. Shared-author books are fully counted for each listed author.",
    shared_authors: sharedAuthors,
    collocations: {
      status: "on-demand",
      note: "Use the author comparison endpoint for source-backed collocations.",
    },
  };
}
