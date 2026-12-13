/** Outlets switched off, kept by name: an outlet added later starts on. */
export const OFF_KEY = "ufcsh:news-off:v1";

export function savedOff(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OFF_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string") : [];
  } catch { return []; }
}

/** Summaries shown or not: on unless switched off. */
export const SUMMARIES_KEY = "ufcsh:news-summaries:v1";

export function savedSummaries(): boolean {
  try { return localStorage.getItem(SUMMARIES_KEY) !== "0"; } catch { return true; }
}
