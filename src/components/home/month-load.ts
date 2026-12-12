import { useEffect, useReducer, useRef } from "react";

/**
 * One month-scoped read on the home screen (the outlook, the sections below
 * it). Only the latest request may land: an answer to an earlier one (a month
 * the owner already tapped past) is dropped, so the hero and the sections can
 * never settle on different months. The last data that arrived stays
 * available: a refetch of the same month keeps it on screen until the new
 * answer lands, even if that answer is a failure; another month's data is
 * marked not current.
 */
type MonthLoadResult<T> = { ok: true; data: T } | { ok: false };

export type MonthLoad<T> = {
  /** The latest request; a settle carrying any other is stale. */
  seq: number;
  key: string | null;
  /** What the latest request asked for besides the key (see `monthLoadView`'s `wanted`). */
  revision?: string;
  settledSeq: number;
  /** The last data that arrived, with the month it belongs to. */
  last: { key: string; data: T } | null;
  /** The month whose latest answer was a failure. */
  failedKey: string | null;
  /** The generation of the request `last` came from; a failed answer leaves it. */
  lastGeneration?: number;
};

export type MonthLoadAction<T> =
  | { type: "request"; seq: number; key: string; revision?: string }
  | { type: "settle"; seq: number; key: string; result: MonthLoadResult<T>; generation: number };

export const INITIAL_MONTH_LOAD: MonthLoad<never> = {
  seq: 0,
  key: null,
  settledSeq: 0,
  last: null,
  failedKey: null,
};

/**
 * The screen's data generation: raised by every change that makes the sections
 * re-read (a sync settled, a target saved, a first sync elsewhere ended), never
 * by a retry or a poll. Data is tagged with the generation of the request that
 * produced it, so "older than the outlook answer" is a fact about the data's
 * generation, not about when answers arrived (`dataAge`).
 */
export type Generation = {
  read: () => number;
  /** Tagged with the generation the request began under, or the one current when it is answered. */
  at: "request" | "answer";
};

/** For a read that never compares ages. */
export const NO_GENERATION: Generation = { read: () => 0, at: "request" };

export function monthLoadReducer<T>(state: MonthLoad<T>, action: MonthLoadAction<T>): MonthLoad<T> {
  switch (action.type) {
    case "request":
      // A retry of the failed month keeps its failure on screen (pending);
      // moving to any other month forgets it, so coming back loads afresh.
      return {
        ...state,
        seq: action.seq,
        key: action.key,
        revision: action.revision,
        failedKey: action.key === state.key ? state.failedKey : null,
      };
    case "settle":
      if (action.seq !== state.seq) return state;
      return action.result.ok
        ? {
            ...state,
            settledSeq: action.seq,
            last: { key: action.key, data: action.result.data },
            lastGeneration: action.generation,
            failedKey: null,
          }
        : { ...state, settledSeq: action.seq, failedKey: action.key };
  }
}

export type MonthLoadView<T> = {
  /** The last data that arrived, for whichever month; null before any. */
  data: T | null;
  /** `data` belongs to the month now requested. */
  current: boolean;
  /** The latest answer for the month now requested was a failure. */
  failed: boolean;
  /** A request has not been answered yet. */
  pending: boolean;
  /** The generation `data` was requested under; absent before any answer. */
  dataGeneration?: number;
};

/**
 * `wanted` is what the current render asks for. A render that wants something
 * the latest request did not ask for is pending already, before its effect
 * dispatches that request: no frame draws the previous answer as settled.
 */
export function monthLoadView<T>(
  state: MonthLoad<T>,
  wanted?: { key: string; revision: string },
): MonthLoadView<T> {
  return {
    data: state.last?.data ?? null,
    current: state.last !== null && state.last.key === state.key,
    failed: state.failedKey !== null && state.failedKey === state.key,
    pending:
      state.settledSeq !== state.seq ||
      (wanted !== undefined && (wanted.key !== state.key || wanted.revision !== state.revision)),
    dataGeneration: state.lastGeneration,
  };
}

/**
 * Loads `key` whenever it or `revision` changes, aborting the request it
 * supersedes. `load` may change identity every render; the latest is used.
 */
export function useMonthLoad<T>(
  key: string,
  revision: string | number,
  load: (signal: AbortSignal) => Promise<T>,
  generation: Generation,
): MonthLoadView<T> {
  const [state, dispatch] = useReducer(monthLoadReducer<T>, INITIAL_MONTH_LOAD as MonthLoad<T>);
  const seqRef = useRef(0);
  const loadRef = useRef(load);
  const generationRef = useRef(generation);

  useEffect(() => {
    loadRef.current = load;
    generationRef.current = generation;
  });

  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const requested = generationRef.current.read();
    const settle = (result: MonthLoadResult<T>) =>
      dispatch({
        type: "settle",
        seq,
        key,
        result,
        generation:
          generationRef.current.at === "answer" ? generationRef.current.read() : requested,
      });
    dispatch({ type: "request", seq, key, revision: String(revision) });
    loadRef.current(controller.signal).then(
      (data) => settle({ ok: true, data }),
      () => {
        if (!controller.signal.aborted) settle({ ok: false });
      },
    );
    return () => controller.abort();
  }, [key, revision]);

  return monthLoadView(state, { key, revision: String(revision) });
}
