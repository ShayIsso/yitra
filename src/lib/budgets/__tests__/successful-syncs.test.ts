import { describe, it, expect } from "vitest";
import { readSuccessfulSyncs, type SuccessfulSyncStore } from "@/lib/budgets";

const EARLY = new Date("2026-09-28T07:00:00Z");
const LATE = new Date("2026-10-02T07:00:00Z");

function store(
  over: Partial<{
    banks: string[];
    successes: { bank: string; finishedAt: Date }[];
    /** Defaults to the earliest of `successes`. */
    firstSuccess: Date | null;
    runningSince: Date | null;
  }> = {},
): SuccessfulSyncStore {
  const data = {
    banks: ["discount", "max"],
    successes: [
      { bank: "discount", finishedAt: LATE },
      { bank: "max", finishedAt: EARLY },
    ],
    runningSince: null,
    ...over,
  };
  return {
    async credentialBankTypes() {
      return data.banks;
    },
    async lastRecordedSuccessPerBank() {
      return data.successes;
    },
    async firstRecordedSuccessAt() {
      if (over.firstSuccess !== undefined) return over.firstSuccess;
      const times = data.successes.map((s) => s.finishedAt.getTime());
      return times.length === 0 ? null : new Date(Math.min(...times));
    },
    async syncRunningSince() {
      return data.runningSince;
    },
  };
}

describe("readSuccessfulSyncs", () => {
  it("is the oldest and freshest of the connected institutions' latest successful syncs", async () => {
    expect(await readSuccessfulSyncs(store())).toEqual({
      connected: ["discount", "max"],
      runningSince: null,
      oldest: EARLY,
      freshest: LATE,
    });
  });

  it("does not let a connected institution that never succeeded hold the oldest back", async () => {
    const synced = await readSuccessfulSyncs(
      store({
        banks: ["discount", "max", "visaCal"],
        successes: [
          { bank: "discount", finishedAt: LATE },
          { bank: "max", finishedAt: LATE },
        ],
      }),
    );
    expect(synced).toMatchObject({ connected: ["discount", "max", "visaCal"], oldest: LATE });
  });

  it("leaves out a stored institution the registry no longer knows, as connected and as a sync", async () => {
    const synced = await readSuccessfulSyncs(
      store({
        banks: ["discount", "retired-institution"],
        successes: [
          { bank: "discount", finishedAt: LATE },
          { bank: "retired-institution", finishedAt: EARLY },
        ],
      }),
    );
    expect(synced).toMatchObject({ connected: ["discount"], oldest: LATE, freshest: LATE });
  });

  it("leaves out the success of an institution whose credential was deleted", async () => {
    const synced = await readSuccessfulSyncs(store({ banks: ["discount"] }));
    expect(synced).toMatchObject({ oldest: LATE, freshest: LATE });
  });

  it("is none with no successful sync", async () => {
    expect(await readSuccessfulSyncs(store({ successes: [] }))).toMatchObject({
      oldest: null,
      freshest: null,
    });
  });

  it("is none throughout the first run, even after one institution finished it", async () => {
    const runStart = new Date("2026-10-02T06:50:00Z");
    const synced = await readSuccessfulSyncs(
      store({ successes: [{ bank: "discount", finishedAt: LATE }], runningSince: runStart }),
    );
    expect(synced).toEqual({
      connected: ["discount", "max"],
      runningSince: runStart,
      oldest: null,
      freshest: null,
    });
  });

  it("keeps the earlier successes during a later run", async () => {
    const runStart = new Date("2026-10-02T09:00:00Z");
    const synced = await readSuccessfulSyncs(store({ runningSince: runStart }));
    expect(synced).toMatchObject({ runningSince: runStart, oldest: EARLY, freshest: LATE });
  });
});
