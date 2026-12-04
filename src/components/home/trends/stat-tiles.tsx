"use client";

import * as React from "react";
import {
  ArrowCircleDownIcon,
  ArrowCircleUpIcon,
  ChartLineUpIcon,
  PercentIcon,
  PiggyBankIcon,
} from "@/components/icons";
import { Amount } from "@/components/ui/amount";
import { formatPercent } from "@/components/reports/format";
import { DeltaChip, type GoodDirection } from "@/components/reports/parts";
import { cn } from "@/lib/utils";
import { Bone } from "../sections/parts";
import { Sparkline } from "./sparkline";
import {
  statTileView,
  type StatTileKey,
  type StatTilesData,
  type StatTileView,
} from "./trends-view";

type Tile = {
  key: StatTileKey;
  label: string;
  icon: React.ComponentType<{ className?: string; weight?: "duotone" }>;
  good: GoodDirection;
};

/** Investment is the deployment of savings (CLAUDE.md "Financial Metrics"): its moves are not judged. */
const TILES: Tile[] = [
  { key: "income", label: "הכנסות", icon: ArrowCircleDownIcon, good: "up" },
  { key: "expenses", label: "הוצאות", icon: ArrowCircleUpIcon, good: "down" },
  { key: "netSavings", label: "חיסכון נטו", icon: PiggyBankIcon, good: "up" },
  { key: "savingsRate", label: "אחוז חיסכון", icon: PercentIcon, good: "up" },
  { key: "investment", label: "השקעות", icon: ChartLineUpIcon, good: "neutral" },
];

const GRID = "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5";
const TILE =
  "bg-card flex min-w-0 flex-col gap-1.5 rounded-xl border border-[color:var(--card-border)] p-4 shadow-[var(--card-shadow)]";
/** The fifth tile spans the row on a two-column phone grid, so no tile sits alone. */
const LAST_WIDE = "col-span-2 sm:col-span-1";

function TileHead({ tile }: { tile: Tile }) {
  return (
    <h3 className="text-body text-muted-foreground flex items-center gap-2 font-medium">
      <tile.icon weight="duotone" className="text-primary size-5 shrink-0" />
      {tile.label}
    </h3>
  );
}

function TileValue({ tile, value }: { tile: Tile; value: StatTileView["value"] }) {
  switch (value.kind) {
    case "none":
      // The explainer under it says why, in words.
      return <span aria-hidden>—</span>;
    case "unsynced":
      // The section's description says it once on screen; each tile says it to a screen reader.
      return (
        <>
          <span aria-hidden className="text-muted-foreground">
            —
          </span>
          <span className="sr-only">{value.text}</span>
        </>
      );
    case "rate":
      return <span className="tabular-nums">{formatPercent(value.rate)}</span>;
    case "amount":
      return (
        <Amount
          amount={value.amount}
          fractionDigits={0}
          figure
          // Net savings is the one money figure here whose sign is the news; the
          // minus sign carries it alongside the colour.
          colorize={tile.key === "netSavings"}
        />
      );
  }
}

/**
 * The month's five headline figures (#320), each with its change against the
 * month before and a twelve-month sparkline. The comparison's wording sits once
 * in the section header; a tile shows only its chip. A current month nothing of
 * which has synced shows no figures (#375): `notSynced` is then the line saying
 * so, which the header carries.
 */
export function StatTiles({
  data,
  comparedTo,
  notSynced,
}: {
  data: StatTilesData;
  /** The comparison in words, for screen readers; null when there is none. */
  comparedTo: string | null;
  notSynced: string | null;
}) {
  return (
    <ul className={GRID}>
      {TILES.map((tile, i) => {
        const view = statTileView(tile.key, data, notSynced);
        return (
          <li key={tile.key} className={cn(TILE, i === TILES.length - 1 && LAST_WIDE)}>
            <TileHead tile={tile} />
            <p className="text-title font-extrabold tracking-tight">
              <TileValue tile={tile} value={view.value} />
              {view.netWithdrawal && (
                // Net deployment below zero: more came back than went in (CONTEXT.md "net outflow").
                <span className="text-caption text-muted-foreground ms-2 font-normal tracking-normal">
                  משיכה נטו
                </span>
              )}
            </p>
            <p className="text-caption text-muted-foreground flex min-h-5 items-center">
              {view.note?.kind === "explainer" ? (
                view.note.text
              ) : view.note?.kind === "change" && comparedTo ? (
                <DeltaChip change={view.note.change} good={tile.good} comparedTo={comparedTo} />
              ) : null}
            </p>
            <Sparkline
              values={view.series}
              highlight={data.selectedIndex}
              className="mt-auto h-8 w-full"
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Same tiles, same rows, so the swap to figures shifts nothing. */
export function StatTilesSkeleton() {
  return (
    <ul aria-hidden className={GRID}>
      {TILES.map((tile, i) => (
        <li key={tile.key} className={cn(TILE, i === TILES.length - 1 && LAST_WIDE)}>
          <TileHead tile={tile} />
          <p className="text-title">
            <Bone className="w-24" />
          </p>
          <p className="text-caption flex min-h-5 items-center">
            <Bone className="w-14" />
          </p>
          <span className="bg-muted mt-auto block h-8 w-full animate-pulse rounded-lg" />
        </li>
      ))}
    </ul>
  );
}
