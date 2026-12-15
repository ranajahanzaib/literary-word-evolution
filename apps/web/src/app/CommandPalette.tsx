"use client";

import {
  ArrowRight,
  Clock3,
  Command,
  CornerDownLeft,
  Search,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  getBookmarkedWordsSnapshot,
  getEmptyArraySnapshot,
  getRecentSearchesSnapshot,
  recordRecentSearch,
  subscribePreferences,
} from "./preferences";

type PaletteItem = {
  kind: "route" | "search";
  label: string;
  detail: string;
  href?: string;
  value?: string;
};

const routes: PaletteItem[] = [
  {
    kind: "route",
    label: "Guided exploration",
    detail: "Explore words and corpus periods",
    href: "/explore",
  },
  {
    kind: "route",
    label: "Word observatory",
    detail: "Explore the word workspace",
    href: "/word/love",
  },
  {
    kind: "route",
    label: "Concordance explorer",
    detail: "Search source passages",
    href: "/concordance",
  },
  {
    kind: "route",
    label: "Compare words",
    detail: "Compare corpus-observed rates",
    href: "/compare",
  },
  {
    kind: "route",
    label: "Semantic atlas",
    detail: "Inspect semantic neighborhoods",
    href: "/semantic-atlas",
  },
  {
    kind: "route",
    label: "Vocabulary shifts",
    detail: "Discover period-specific vocabulary",
    href: "/vocabulary",
  },
  {
    kind: "route",
    label: "Corpus observatory",
    detail: "Inspect source coverage",
    href: "/corpus",
  },
  {
    kind: "route",
    label: "Historical book library",
    detail: "Browse source books",
    href: "/books",
  },
  {
    kind: "route",
    label: "Research register",
    detail: "Review local artifacts and runs",
    href: "/research",
  },
  {
    kind: "route",
    label: "Methodology",
    detail: "Read measures and limitations",
    href: "/methodology",
  },
  {
    kind: "route",
    label: "Settings",
    detail: "Display and motion preferences",
    href: "/settings",
  },
];

export default function CommandPalette() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const recentSnapshot = useSyncExternalStore(
    subscribePreferences,
    getRecentSearchesSnapshot,
    getEmptyArraySnapshot,
  );
  const bookmarksSnapshot = useSyncExternalStore(
    subscribePreferences,
    getBookmarkedWordsSnapshot,
    getEmptyArraySnapshot,
  );
  const recent = JSON.parse(recentSnapshot) as string[];
  const bookmarks = JSON.parse(bookmarksSnapshot) as string[];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        returnFocusRef.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        setQuery("");
        setActive(0);
        setOpen(true);
      } else if (
        event.key === "Escape" &&
        document.querySelector(".command-palette")
      ) {
        setOpen(false);
      }
    };
    const onOpen = (event: Event) => {
      const trigger = (event as CustomEvent<{ trigger?: HTMLElement }>).detail
        ?.trigger;
      returnFocusRef.current =
        trigger ??
        (document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
      setQuery("");
      setActive(0);
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("lexicon-atlas-open-command-palette", onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("lexicon-atlas-open-command-palette", onOpen);
    };
  }, []);

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
    else requestAnimationFrame(() => returnFocusRef.current?.focus());
  }, [open]);

  const matchingRoutes = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return routes.filter(
      (item) =>
        !needle ||
        `${item.label} ${item.detail}`.toLocaleLowerCase().includes(needle),
    );
  }, [query]);
  const items = useMemo<PaletteItem[]>(() => {
    const needle = query.trim();
    const search = needle
      ? [
          {
            kind: "search" as const,
            label: `Search for “${needle}”`,
            detail: "Open the word observatory",
            value: needle,
          },
        ]
      : [];
    const normalizedNeedle = needle.toLocaleLowerCase();
    const recentItems = recent
      .filter(
        (word) =>
          (!normalizedNeedle || word.includes(normalizedNeedle)) &&
          !matchingRoutes.some(
            (item) => item.label.toLocaleLowerCase() === word,
          ),
      )
      .map((word) => ({
        kind: "search" as const,
        label: word,
        detail: "Recent search",
        value: word,
      }));
    const bookmarkItems = bookmarks
      .filter(
        (word) =>
          (!normalizedNeedle || word.includes(normalizedNeedle)) &&
          !recent.includes(word),
      )
      .map((word) => ({
        kind: "search" as const,
        label: word,
        detail: "Bookmarked word",
        value: word,
      }));
    return [...search, ...matchingRoutes, ...recentItems, ...bookmarkItems];
  }, [bookmarks, matchingRoutes, query, recent]);
  const selectedIndex = Math.min(active, Math.max(0, items.length - 1));

  const execute = (item: PaletteItem) => {
    setOpen(false);
    if (item.kind === "route" && item.href) {
      router.push(item.href);
      return;
    }
    const value = item.value?.trim();
    if (!value) return;
    recordRecentSearch(value);
    if (/\s/.test(value))
      router.push(`/concordance?q=${encodeURIComponent(value)}&mode=phrase`);
    else router.push(`/?word=${encodeURIComponent(value.toLocaleLowerCase())}`);
  };

  if (!open) return null;
  return (
    <div
      className="command-palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <section
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-labelledby="command-palette-title"
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const focusable = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              "input:not([disabled]),button:not([disabled])",
            ),
          );
          const first = focusable[0],
            last = focusable.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <h2 id="command-palette-title" className="sr-only">
          Research command palette
        </h2>
        <div className="command-palette-input">
          <Search size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => Math.min(index + 1, items.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => Math.max(index - 1, 0));
              } else if (event.key === "Enter" && items[selectedIndex]) {
                event.preventDefault();
                execute(items[selectedIndex]);
              }
            }}
            placeholder="Search a word or jump to a workspace…"
            aria-label="Search or navigate"
          />
          <kbd>ESC</kbd>
        </div>
        <div
          className="command-palette-results"
          role="listbox"
          aria-label="Search and navigation results"
        >
          {items.length ? (
            items.map((item, index) => (
              <button
                key={`${item.kind}-${item.label}-${index}`}
                className={`command-palette-item ${index === selectedIndex ? "active" : ""}`}
                role="option"
                aria-selected={index === selectedIndex}
                onMouseEnter={() => setActive(index)}
                onClick={() => execute(item)}
              >
                <span className="command-palette-item-icon">
                  {item.detail === "Recent search" ? (
                    <Clock3 size={16} />
                  ) : item.kind === "search" ? (
                    <Search size={16} />
                  ) : (
                    <ArrowRight size={16} />
                  )}
                </span>
                <span className="command-palette-item-copy">
                  <strong>{item.label}</strong>
                  <small>{item.detail}</small>
                </span>
                {index === active && (
                  <CornerDownLeft size={15} className="command-palette-enter" />
                )}
              </button>
            ))
          ) : (
            <p className="command-palette-empty">
              No matching workspaces or saved searches.
            </p>
          )}
        </div>
        <footer className="command-palette-footer">
          <span>
            <Command size={12} />K <span>Open anytime</span>
          </span>
          <span>
            ↑ ↓ <span>Navigate</span>
          </span>
          <span>
            ↵ <span>Open selection</span>
          </span>
        </footer>
      </section>
    </div>
  );
}
