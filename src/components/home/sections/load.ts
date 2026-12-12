import * as React from "react";
import { useMonthLoad, type MonthLoadView } from "../month-load";
import type { DataAge } from "../outlook-view";

/** Data read for every month alike (balances, queues, the latest rows): a month change keeps it. */
export const ANY_MONTH = "any";

export type SectionLoad<T> = {
  /** The answer for the key now requested, kept on screen through a re-read. */
  data: T | null;
  /** The latest answer for any key: a skeleton keeps its shape across a month change. */
  last: T | null;
  /** There is nothing to show and the latest read failed. */
  failed: boolean;
  /** A read has not been answered yet. */
  pending: boolean;
  /** The underlying read, for `dataAge`. */
  read: Pick<MonthLoadView<T>, "current" | "pending" | "failed" | "dataGeneration">;
  retry: () => void;
};

/**
 * One home section's read, through `useMonthLoad` so only the latest answer
 * lands. `key` is the month key for month-scoped data, or {@link ANY_MONTH}.
 * Each section reads and retries on its own, so one failure blanks only that
 * section.
 */
export function useSectionLoad<T>(
  url: string,
  key: string,
  refreshKey: string,
  generation: number,
): SectionLoad<T> {
  const [attempt, setAttempt] = React.useState(0);
  const load = useMonthLoad<T>(
    key,
    `${refreshKey}:${attempt}`,
    (signal) =>
      // A microtask later: child effects run before their parent's, and the
      // hero's outlook request (first on screen) must not queue behind the
      // sections on the browser's per-host connection limit.
      Promise.resolve().then(async () => {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(String(res.status));
        return (await res.json()) as T;
      }),
    { read: () => generation, at: "request" },
  );
  const retry = React.useCallback(() => setAttempt((a) => a + 1), []);
  return sectionLoadOf(load, retry);
}

/** A read's view as a section's load. */
export function sectionLoadOf<T>(load: MonthLoadView<T>, retry: () => void): SectionLoad<T> {
  const data = load.current ? load.data : null;
  return {
    data,
    last: load.data,
    failed: data === null && load.failed,
    pending: load.pending,
    read: load,
    retry,
  };
}

/** A section whose data is `failed` behind the outlook draws its error with a retry, not that data. */
export function failedBehind<T>(load: SectionLoad<T>, age: DataAge): SectionLoad<T> {
  return age === "failed" ? { ...load, data: null, failed: true } : load;
}
