/**
 * What leaving the transaction sheet must do with its description field
 * (#364). Every way out (either close button, swipe, backdrop, Escape, the
 * save button) asks this first, so typed text is never dropped silently.
 *
 * - `close`: nothing to write.
 * - `save`: write `customDescription` first and close only once it succeeds.
 * - `wait`: a save is already running; its outcome closes the sheet or keeps
 *   it open, so a second request would only duplicate it.
 */
export type SheetDismissal =
  | { kind: "close" }
  | { kind: "wait" }
  | { kind: "save"; customDescription: string | null };

/**
 * A blank field means no custom description: the bank's `description` shows
 * again (it is never edited). Stored values are normalised too, so an
 * untouched field whose stored text carries stray spaces is not a change.
 */
function customDescriptionOf(text: string | null): string | null {
  const trimmed = text?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export function sheetDismissal({
  draft,
  stored,
  saving,
}: {
  /** The field's current text. */
  draft: string;
  /** The row's custom description as last written. */
  stored: string | null;
  /** A description save is in flight. */
  saving: boolean;
}): SheetDismissal {
  if (saving) return { kind: "wait" };
  const next = customDescriptionOf(draft);
  return next === customDescriptionOf(stored)
    ? { kind: "close" }
    : { kind: "save", customDescription: next };
}
