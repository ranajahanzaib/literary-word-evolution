import type { StarterBook } from "./starter-data";

export type AuthorEvidence = {
  book_id: string;
  title: string;
  source_url: string;
  text: string;
};

const stopwords = new Set(
  "a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should s t d ll ve re m".split(" "),
);
const tokenPattern = /[\p{L}]+(?:['’][\p{L}]+)*(?:-[\p{L}]+)*/gu;
const sentencePattern = /[^.!?]+(?:[.!?]+['"’”)]*|$)/g;

export function splitCorpusSentences(raw: string): string[] {
  let text = raw;
  const start = text.toLocaleLowerCase().indexOf("*** start of");
  if (start >= 0) {
    const newline = text.indexOf("\n", start);
    text = newline >= 0 ? text.slice(newline + 1) : "";
  }
  const end = text.toLocaleLowerCase().indexOf("*** end of");
  if (end >= 0) text = text.slice(0, end);
  text = text.replace(/<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>/gi, " ");
  return text.split(/\r?\n/).flatMap((line) =>
    [...line.matchAll(sentencePattern)].map((match) => match[0].trim()).filter(Boolean),
  );
}

type Context = {
  sentences: number;
  pairs: number;
  books: Set<string>;
  evidence: AuthorEvidence[];
};

export class AuthorCollocations {
  private sentences = 0;
  private targetSentences = 0;
  private contexts = new Map<string, Context>();

  constructor(private word: string, private window: number) {}

  addBook(book: StarterBook, raw: string) {
    for (const sentence of splitCorpusSentences(raw)) {
      const tokens = [...sentence.matchAll(tokenPattern)].map((m) => m[0].toLocaleLowerCase());
      if (!tokens.length) continue;
      this.sentences++;
      const positions = tokens.flatMap((token, index) => token === this.word ? [index] : []);
      for (const token of new Set(tokens)) {
        if (token.length < 2 || token === this.word || stopwords.has(token)) continue;
        const context = this.contexts.get(token) ?? {
          sentences: 0, pairs: 0, books: new Set<string>(), evidence: [],
        };
        context.sentences++;
        this.contexts.set(token, context);
      }
      if (!positions.length) continue;
      this.targetSentences++;
      const nearby = new Set<string>();
      for (const position of positions) {
        for (let i = Math.max(0, position - this.window); i < Math.min(tokens.length, position + this.window + 1); i++) {
          const token = tokens[i];
          if (token.length >= 2 && token !== this.word && !stopwords.has(token)) nearby.add(token);
        }
      }
      for (const token of nearby) {
        const context = this.contexts.get(token)!;
        context.pairs++;
        context.books.add(book.id);
        if (context.evidence.length < 2) context.evidence.push({
          book_id: book.id, title: book.title, source_url: book.source_url,
          text: sentence.replace(/\s+/g, " ").slice(0, 320),
        });
      }
    }
  }

  pairCount(word: string) {
    return { pairs: this.contexts.get(word)?.pairs ?? 0, sentences: this.sentences };
  }

  results(limit: number) {
    const collocations = [...this.contexts].flatMap(([word, context]) => {
      if (context.pairs < 2 || !this.targetSentences || !this.sentences) return [];
      const probability = context.pairs / this.sentences;
      const pmi = Math.log2((context.pairs * this.sentences) / (this.targetSentences * context.sentences));
      const npmi = probability === 1 ? 1 : pmi / -Math.log2(probability);
      return [{
        word, cooccurrence_sentences: context.pairs, context_sentences: context.sentences,
        normalized_pmi: npmi, books_containing: context.books.size, evidence: context.evidence,
      }];
    }).sort((a, b) => b.normalized_pmi - a.normalized_pmi ||
      b.cooccurrence_sentences - a.cooccurrence_sentences || a.word.localeCompare(b.word));
    return { sentences: this.sentences, target_sentences: this.targetSentences, collocations: collocations.slice(0, limit) };
  }
}
