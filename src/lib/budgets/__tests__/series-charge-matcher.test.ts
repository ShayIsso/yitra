/**
 * One definition of a series' charges (#381): the due rule and the evidence
 * behind liveness, the series amount and the anomaly detectors all read
 * `seriesCharges`; none matches postings by merchant on its own. Seeded random
 * worlds, so a failure names a reproducible case. All names and figures invented.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { recurringDueThisMonth, type OutlookRow } from "@/lib/budgets";
import {
  indexChargesByMerchant,
  projectSeries,
  reversedAsOf,
  seriesCharges,
} from "@/lib/recurring-detection";
import { debit, evidenceOf, monthRows, series, type RecurringWorld } from "./recurring-world";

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
const NAMES = ["Invented Gym", "Invented Phone"];

/**
 * Monthly series charged on the 6th, January to July, at up to ±20% of their
 * amount, some postings reversed within the week; and stray same-merchant rows
 * on the 20th at a tenth or ten times the amount, each after at least three
 * unreversed postings, so no reference is pulled outside the band.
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
  it("lists as the month's postings exactly the matcher's charges, never a stray row", () => {
    let checked = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const { world, strays } = randomWorld(seed);
      const evidence = evidenceOf(world.rows);
      const from = `${world.today.slice(0, 8)}01`;
      const reversedToday = reversedAsOf(evidence, world.today);
      const beforeMonth = new Set([...reversedToday].filter((id) => id.split("@")[1] < from));
      const spend = new Set(monthRows(world).map((r) => r.id));
      const index = indexChargesByMerchant(evidence);

      const { charges } = recurringDueThisMonth({
        month: world.month,
        today: world.today,
        patterns: world.patterns,
        transactions: evidence,
        rows: monthRows(world),
      });
      for (const charge of charges) {
        const pattern = world.patterns.find((p) => p.id === charge.id)!;
        const expected = seriesCharges(pattern.merchant, index, beforeMonth)
          .filter((t) => t.date >= from && t.date <= world.today && spend.has(t.id))
          .map((t) => t.id);
        expect(charge.postingIds, `seed ${seed}`).toEqual(expected);
        expect(
          charge.postingIds?.some((id) => strays.has(id)),
          `seed ${seed}`,
        ).toBe(false);
        checked += 1;
      }

      const today = new Date(`${world.today}T00:00:00Z`);
      projectSeries(world.patterns, evidence, today).forEach((p) => {
        const last = p.evidence?.lastObservedChargeDate.toISOString().slice(0, 10);
        expect(last === undefined || last.endsWith("-06"), `seed ${seed}`).toBe(true);
      });
    }
    expect(checked).toBeGreaterThan(300);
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
