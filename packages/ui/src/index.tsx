import type { BookCoverData } from "@lexicon/shared-types";

function AbstractBookCover({ book }: { book: BookCoverData }) {
  const palette = Number.parseInt(book.id, 10) % 4;
  return (
    <div
      className="book-cover"
      data-palette={palette}
      role="img"
      aria-label={`Abstract typographic cover for ${book.title}, ${book.year}; generated for Lexicon Atlas, not the original edition cover.`}
    >
      <span className="book-cover-label">LEXICON ATLAS · ABSTRACT COVER</span>
      <strong>{book.title}</strong>
      <span className="book-cover-year">{book.year}</span>
      <span className="book-cover-id">PG-19 · {book.id}</span>
    </div>
  );
}

export { AbstractBookCover };
