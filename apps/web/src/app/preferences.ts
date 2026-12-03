export type Theme = "dark" | "light";

const preferencesChanged = "lexicon-atlas-preferences-changed";
const recentSearchesKey = "lexicon-atlas-recent-searches";
const bookmarkedWordsKey = "lexicon-atlas-bookmarked-words";
const savedComparisonsKey = "lexicon-atlas-saved-comparisons";

export type SavedComparisonSet = {
  id: string;
  words: string[];
  saved_at: string;
};

function readWordList(key: string): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function getRecentSearches(): string[] {
  return readWordList(recentSearchesKey);
}

export function getRecentSearchesSnapshot(): string {
  return JSON.stringify(getRecentSearches());
}

export function getEmptyArraySnapshot(): string {
  return "[]";
}

export function recordRecentSearch(word: string) {
  const normalized = word.trim().toLocaleLowerCase();
  if (!normalized) return;
  const next = [
    normalized,
    ...getRecentSearches().filter((item) => item !== normalized),
  ].slice(0, 8);
  window.localStorage.setItem(recentSearchesKey, JSON.stringify(next));
  window.dispatchEvent(new Event(preferencesChanged));
}

export function getBookmarkedWords(): string[] {
  return readWordList(bookmarkedWordsKey);
}

export function getBookmarkedWordsSnapshot(): string {
  return JSON.stringify(getBookmarkedWords());
}

export function getSavedComparisonSets(): SavedComparisonSet[] {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(savedComparisonsKey) ?? "[]",
    );
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item): item is SavedComparisonSet =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as SavedComparisonSet).id === "string" &&
          Array.isArray((item as SavedComparisonSet).words) &&
          (item as SavedComparisonSet).words.every(
            (word) => typeof word === "string",
          ) &&
          typeof (item as SavedComparisonSet).saved_at === "string",
      )
      .slice(0, 20);
  } catch {
    return [];
  }
}

export function getSavedComparisonSetsSnapshot(): string {
  return JSON.stringify(getSavedComparisonSets());
}

export function saveComparisonSet(words: string[]): SavedComparisonSet[] {
  const normalized = [
    ...new Set(
      words.map((word) => word.trim().toLocaleLowerCase()).filter(Boolean),
    ),
  ];
  if (normalized.length < 2 || normalized.length > 5)
    return getSavedComparisonSets();
  const current = getSavedComparisonSets();
  if (
    current.some(
      (item) => JSON.stringify(item.words) === JSON.stringify(normalized),
    )
  )
    return current;
  const next = [
    {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      words: normalized,
      saved_at: new Date().toISOString(),
    },
    ...current,
  ].slice(0, 20);
  window.localStorage.setItem(savedComparisonsKey, JSON.stringify(next));
  window.dispatchEvent(new Event(preferencesChanged));
  return next;
}

export function removeComparisonSet(id: string): SavedComparisonSet[] {
  const next = getSavedComparisonSets().filter((item) => item.id !== id);
  window.localStorage.setItem(savedComparisonsKey, JSON.stringify(next));
  window.dispatchEvent(new Event(preferencesChanged));
  return next;
}

export function toggleBookmarkedWord(word: string): string[] {
  const normalized = word.trim().toLocaleLowerCase();
  const current = getBookmarkedWords();
  const next = current.includes(normalized)
    ? current.filter((item) => item !== normalized)
    : [normalized, ...current].slice(0, 100);
  window.localStorage.setItem(bookmarkedWordsKey, JSON.stringify(next));
  window.dispatchEvent(new Event(preferencesChanged));
  return next;
}

export function subscribePreferences(onChange: () => void) {
  window.addEventListener(preferencesChanged, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(preferencesChanged, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function getThemeSnapshot(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function getServerThemeSnapshot(): Theme {
  return "dark";
}

export function getReducedMotionSnapshot(): boolean {
  return document.documentElement.dataset.reducedMotion === "true";
}

export function getServerReducedMotionSnapshot(): boolean {
  return false;
}

export function setThemePreference(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  window.localStorage.setItem("lexicon-atlas-theme", theme);
  window.dispatchEvent(new Event(preferencesChanged));
}

export function setReducedMotionPreference(enabled: boolean) {
  if (enabled) document.documentElement.dataset.reducedMotion = "true";
  else delete document.documentElement.dataset.reducedMotion;
  window.localStorage.setItem("lexicon-atlas-reduced-motion", String(enabled));
  window.dispatchEvent(new Event(preferencesChanged));
}
