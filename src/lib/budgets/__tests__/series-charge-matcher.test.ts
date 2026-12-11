/**
 * One definition of a series' charges (#381): the due rule and the evidence
 * behind liveness, the series amount and the anomaly detectors all read
 * `seriesCharges`; none matches postings by merchant on its own. Seeded random
 * worlds, so a failure names a reproducible case. All names and figures invented.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { syncDayOf } from "@/lib/calendar";
import { recurringDueThisMonth, type OutlookRow } from "@/lib/budgets";
import {
  indexChargesByMerchant,
  projectSeries,
  reversedAsOf,
  seriesCharges,
  type DetectionTransaction,
} from "@/lib/recurring-detection";
import {
  debit,
  evidenceOf,
  inputOf,
  monthRows,
  series,
  type RecurringWorld,
} from "./recurring-world";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

const byDateThenId = (a: DetectionTransaction, b: DetectionTransaction) =>
  a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The band, worked out apart from the matcher: within 2.5× of the median of the previous ≤3 unreversed postings. */
function inBandAt(
  postings: readonly DetectionTransaction[],
  i: number,
  reversed: ReadonlySet<string>,
): boolean {
  const previous = postings
    .slice(0, i)
    .filter((t) => !reversed.has(t.id))
    .slice(-3)
    .map((t) => Math.round(-t.chargedAmount * 100))
    .sort((a, b) => a - b);
  if (previous.length === 0) return true;
  const mid = Math.floor(previous.length / 2);
  const reference =
    previous.length % 2 === 1 ? previous[mid] : (previous[mid - 1] + previous[mid]) / 2;
  const agorot = Math.round(-postings[i].chargedAmount * 100);
  return agorot * 2.5 >= reference && agorot <= reference * 2.5;
}

const NAMES = ["Invented Gym", "Invented Phone"];

/**
 * Monthly series charged on the 6th, January to July, at up to ±20% of their
 * amount, some postings reversed within the week; and stray same-merchant rows
 * on the 20th at a tenth or ten times the amount, each after at least three
 * unreversed postings, so no reference is pulled outside the band. In the
 * world's own month, seen from the 9th on, a series may also post two rows at 0.3× on the 7th and 8th,
 * each reversed the next day, then a 0.2× row on the 14th: a stray against the
 * series' reference, but in band of one the reversed rows had entered.
 */
function randomWorld(seed: number): { world: RecurringWorld; strays: Set<string> } {
  const random = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const month = int(3, 7);
  const todayDay = int(1, 28);
  const today = `2026-${pad(month)}-${pad(todayDay)}`;
  const rows: OutlookRow[] = [];
  const strays = new Set<string>();

  for (const name of NAMES.slice(0, int(1, 2))) {
    const agorot = int(2_000, 200_000);
    let unreversedSinceStray = 0;
    for (let m = 1; m <= month; m++) {
      const charged = Math.round((agorot * int(80, 120)) / 100) / 100;
      const posting = debit(name, `2026-${pad(m)}-06`, charged);
      rows.push(posting);
      if (random() < 0.25) {
        rows.push({
          ...debit(name, `2026-${pad(m)}-${pad(int(6, 9))}`, -charged),
          id: `${posting.id} reversal`,
        });
      } else {
        unreversedSinceStray += 1;
      }
      if (unreversedSinceStray >= 3 && random() < 0.4) {
        const stray = debit(
          name,
          `2026-${pad(m)}-20`,
          (agorot * (random() < 0.5 ? 1 : 100)) / 1000,
        );
        rows.push(stray);
        strays.add(stray.id);
        unreversedSinceStray = 0;
      }
      if (m === month && todayDay >= 9 && unreversedSinceStray >= 3 && random() < 0.5) {
        for (const day of [7, 8]) {
          const reversedRow = debit(
            name,
            `2026-${pad(m)}-${pad(day)}`,
            Math.round(agorot * 0.3) / 100,
          );
          rows.push(reversedRow, {
            ...debit(name, `2026-${pad(m)}-${pad(day + 1)}`, reversedRow.chargedAmount),
            id: `${reversedRow.id} reversal`,
          });
          strays.add(reversedRow.id);
        }
        const stray = debit(name, `2026-${pad(m)}-14`, Math.round(agorot * 0.2) / 100);
        rows.push(stray);
        strays.add(stray.id);
      }
    }
  }
  return {
    world: {
      month: { year: 2026, month },
      today,
      now: new Date(`${today}T09:00:00Z`),
      patterns: NAMES.map((name) => series(name)),
      rows,
    },
    strays,
  };
}

describe("one series-charge matcher (#381)", () => {
  it("lists as the month's postings liveness' charges and only the in-band postings reversed as of today, never a stray row", () => {
    let checked = 0;
    let reversedListed = 0;
    let strayAfterReversalsSeen = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const { world, strays } = randomWorld(seed);
      const evidence = evidenceOf(world.rows);
      const from = `${world.today.slice(0, 8)}01`;
      const reversedToday = reversedAsOf(evidence, world.today);
      const spend = new Set(monthRows(world).map((r) => r.id));
      const index = indexChargesByMerchant(evidence);

      const { charges } = recurringDueThisMonth(inputOf(world));
      for (const charge of charges) {
        const pattern = world.patterns.find((p) => p.id === charge.id)!;
        const name = pattern.id.replace("series-", "");
        const postings = evidence
          .filter((t) => t.description === name && t.chargedAmount < 0)
          .sort(byDateThenId);
        const reversedInBand = postings.filter(
          (t, i) =>
            t.date >= from && reversedToday.has(t.id) && inBandAt(postings, i, reversedToday),
        );
        const liveness = seriesCharges(pattern.merchant, index, reversedToday).charges;
        const expected = [...liveness.filter((t) => t.date >= from), ...reversedInBand]
          .sort(byDateThenId)
          .filter((t) => t.date <= world.today && spend.has(t.id))
          .map((t) => t.id);
        expect(charge.postingIds, `seed ${seed}`).toEqual(expected);
        expect(
          charge.postingIds?.some((id) => strays.has(id)),
          `seed ${seed}`,
        ).toBe(false);
        reversedListed += charge.postingIds?.filter((id) => reversedToday.has(id)).length ?? 0;
        strayAfterReversalsSeen += postings.filter(
          (t) => t.date === `${from.slice(0, 8)}14` && t.date <= world.today,
        ).length;
        checked += 1;
      }

      const today = new Date(`${world.today}T00:00:00Z`);
      projectSeries(world.patterns, evidence, today, syncDayOf(today)).forEach((p) => {
        const last = p.evidence?.lastObservedChargeDate.toISOString().slice(0, 10);
        expect(last === undefined || last.endsWith("-06"), `seed ${seed}`).toBe(true);
      });
    }
    expect(checked).toBeGreaterThan(300);
    expect(reversedListed).toBeGreaterThan(20);
    expect(strayAfterReversalsSeen).toBeGreaterThan(20);
  });

  it("leaves merchant matching of postings to the matcher: no budgets file reads merchant identity", () => {
    const dir = path.join(process.cwd(), "src/lib/budgets");
    const sources = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(sources).toContain("recurring-due.ts");
    for (const file of sources) {
      const source = readFileSync(path.join(dir, file), "utf8");
      expect(source, file).not.toMatch(/\b(sameMerchant|merchantKey)\b/);
    }
  });

  it("calls merchant identity in recurring detection only to match charges, cluster and align series", () => {
    const dir = path.join(process.cwd(), "src/lib/recurring-detection");
    const callers = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .filter((f) => /\bsameMerchant\(/.test(readFileSync(path.join(dir, f), "utf8")));
    expect(callers.sort()).toEqual(["detect.ts", "project.ts", "scan.ts"]);
    const project = readFileSync(path.join(dir, "project.ts"), "utf8");
    expect(project.match(/\bsameMerchant\(/g)).toHaveLength(1);
    expect(project).toMatch(/export function seriesCharges\([^)]*\)[^{]*\{[^}]*sameMerchant\(/);
  });
});
