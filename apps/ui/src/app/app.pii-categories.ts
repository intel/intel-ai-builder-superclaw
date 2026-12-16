/**
 * The custom PII category selection used when `piiLevel === "custom"`.
 *
 * The selection is persisted to localStorage so it survives a reload. Every
 * path that loads or stores it normalizes the list first.
 */
import { createSignal } from "solid-js";

const PII_CUSTOM_CATS_KEY = "openwork.pii-custom-categories.v1";

/** Trims and de-duplicates a stored or user-supplied category list. */
export const sanitizeCustomPiiCategories = (cats: unknown): string[] => {
  if (!Array.isArray(cats)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const cat of cats) {
    if (typeof cat !== "string") continue;
    const normalized = cat.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
};

export const readStoredCustomPiiCategories = (): string[] => {
  try {
    const raw =
      typeof window !== "undefined"
        ? window.localStorage.getItem(PII_CUSTOM_CATS_KEY)
        : null;
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return sanitizeCustomPiiCategories(parsed);
  } catch {
    return [];
  }
};

const persistCustomPiiCategories = (cats: readonly string[]) => {
  try {
    window.localStorage.setItem(PII_CUSTOM_CATS_KEY, JSON.stringify(cats));
  } catch {
    /* ignore */
  }
};

export const createPiiCategories = () => {
  const [customPiiCategories, setCustomPiiCategoriesSignal] = createSignal<
    string[]
  >(readStoredCustomPiiCategories());

  const setCustomPiiCategories = (cats: string[]) => {
    const sanitized = sanitizeCustomPiiCategories(cats);
    setCustomPiiCategoriesSignal(sanitized);
    persistCustomPiiCategories(sanitized);
  };

  return { customPiiCategories, setCustomPiiCategories };
};
