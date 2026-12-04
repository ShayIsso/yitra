"use client";

import * as React from "react";
import { GaugeIcon } from "@/components/icons";
import { BudgetVerdictChip, SavingsVerdict } from "@/components/budget-verdict";
import { CategoryDot } from "@/components/category-dot";
import { settingsSectionHref } from "@/components/settings/sections";
import { Amount } from "@/components/ui/amount";
import { Card } from "@/components/ui/card";
import type { BudgetStatus, SavingsTargetStatus } from "@/lib/budgets";
import type { Category } from "@/lib/categories";
import { cn } from "@/lib/utils";
import type { SectionFigures } from "../outlook-view";
import type { SectionLoad } from "./load";
import { Bone, Section, SectionBody, SectionEmpty } from "./parts";
import { budgetTileView, savingsTargetView } from "./view";

export type BudgetsSummary = {
  budgets: BudgetStatus[];
  savingsTarget: SavingsTargetStatus | null;
};

const RING_SIZE = 56;
const RING_STROKE = 6;

function Ring({ fill, attention }: { fill: number; attention: boolean }) {
  const r = (RING_SIZE - RING_STROKE) / 2;
  const c = RING_SIZE / 2;
  return (
    <svg
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      className="-rotate-90"
      aria-hidden="true"
    >
      <circle
        cx={c}
        cy={c}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={RING_STROKE}
        className="text-muted"
      />
      {fill > 0 && (
        <circle
          cx={c}
          cy={c}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray={`${fill} 1`}
          className={attention ? "text-attention" : "text-bar-strong"}
        />
      )}
    </svg>
  );
}

const TILE = "flex-row items-center gap-3 p-3";

function RingTile({
  status,
  category,
  notSynced,
}: {
  status: BudgetStatus;
  category: Category | undefined;
  notSynced: string | null;
}) {
  const view = budgetTileView(status.pace, notSynced);
  return (
    <Card className={TILE}>
      <div className="relative grid shrink-0 place-items-center">
        {view.kind === "pace" ? (
          <>
            <Ring fill={view.ring.fill} attention={view.ring.attention} />
            {view.ring.percent !== null && (
              <span className="text-caption absolute font-bold tabular-nums">
                {view.ring.percent}%
              </span>
            )}
          </>
        ) : (
          <Ring fill={0} attention={false} />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <p className="text-body flex w-full min-w-0 items-center gap-1.5 font-semibold">
          {category && <CategoryDot color={category.color} />}
          <span className="truncate">{category?.name ?? "—"}</span>
        </p>
        {view.kind === "pace" ? (
          <>
            <p className="text-caption text-muted-foreground">
              <Amount amount={view.spent} colorize={false} fractionDigits={0} /> מתוך{" "}
              <Amount amount={view.limit} colorize={false} fractionDigits={0} />
            </p>
            <span className="mt-1 flex">
              <BudgetVerdictChip verdict={view.verdict} />
            </span>
          </>
        ) : (
          <>
            <p className="text-caption text-muted-foreground">
              תקרה חודשית <Amount amount={view.limit} colorize={false} fractionDigits={0} />
            </p>
            <p className="text-caption text-muted-foreground mt-1 min-h-5">{view.text}</p>
          </>
        )}
      </div>
    </Card>
  );
}

function RingTileSkeleton() {
  return (
    <Card className={TILE}>
      <span className="bg-muted size-14 shrink-0 animate-pulse rounded-full" />
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <p className="text-body">
          <Bone className="w-24" />
        </p>
        <p className="text-caption">
          <Bone className="w-28" />
        </p>
        <span className="bg-muted mt-1 h-5 w-14 animate-pulse rounded-full" />
      </div>
    </Card>
  );
}

const SAVINGS_ROW =
  "flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3";

/** The month's savings target: actual against target, with the month-close verdict in words. */
function SavingsTargetRow({
  status,
  notSynced,
}: {
  status: SavingsTargetStatus;
  notSynced: string | null;
}) {
  const view = savingsTargetView(status, notSynced);
  return (
    <Card className={cn("gap-0 py-0", SAVINGS_ROW)}>
      <p className="text-body">
        <span className="text-muted-foreground">יעד חיסכון </span>
        <span className="font-semibold">
          {view.kind === "result" && (
            <>
              <Amount amount={view.netSavings} colorize={false} fractionDigits={0} /> מתוך{" "}
            </>
          )}
          <Amount amount={view.target} colorize={false} fractionDigits={0} />
        </span>
      </p>
      {view.kind === "unsynced" ? (
        <span className="text-caption text-muted-foreground">{view.text}</span>
      ) : (
        view.verdict && <SavingsVerdict verdict={view.verdict} />
      )}
    </Card>
  );
}

function SavingsTargetSkeleton() {
  return (
    <Card className={cn("gap-0 py-0", SAVINGS_ROW)}>
      <p className="text-body">
        <Bone className="w-48" />
      </p>
    </Card>
  );
}

const GRID = "grid grid-cols-1 gap-2 sm:grid-cols-2";

/**
 * The month's budgets as rings, driven by the pace the budgets module
 * computed (CONTEXT.md "budget pace"), and the savings target when one is set.
 * The budgets wait as the skeleton while the month's sync fact is unknown;
 * while nothing of the current month has synced, the line saying so stands in
 * place of each pace (#375).
 */
export function BudgetsSection({
  load,
  categoriesById,
  figures,
}: {
  load: SectionLoad<BudgetsSummary>;
  categoriesById: ReadonlyMap<string, Category>;
  figures: SectionFigures;
}) {
  const { last } = load;
  const skeletonTiles = last ? Math.max(1, last.budgets.length) : 2;
  const notSynced = figures.kind === "show" ? figures.notSynced : null;
  return (
    <Section title="תקציבים" link={{ label: "ניהול", href: settingsSectionHref("budgets") }}>
      <SectionBody
        load={figures.kind === "show" ? load : { ...load, data: null }}
        what="התקציבים"
        skeleton={
          <div className="flex flex-col gap-2">
            {last?.savingsTarget && <SavingsTargetSkeleton />}
            <div className={GRID}>
              {Array.from({ length: skeletonTiles }, (_, i) => (
                <RingTileSkeleton key={i} />
              ))}
            </div>
          </div>
        }
      >
        {(data) => (
          <div className="flex flex-col gap-2">
            {data.savingsTarget && (
              <SavingsTargetRow status={data.savingsTarget} notSynced={notSynced} />
            )}
            {data.budgets.length === 0 ? (
              <SectionEmpty
                icon={<GaugeIcon weight="duotone" className="size-6" />}
                heading="עוד אין תקציבים"
                explainer="תקרה חודשית לקטגוריה תופיע כאן כטבעת, עם הקצב שבו החודש מתקדם."
                action={{ label: "הגדרת תקציב", href: settingsSectionHref("budgets") }}
              />
            ) : (
              <div className={GRID}>
                {data.budgets.map((status) => (
                  <RingTile
                    key={status.budget.id}
                    status={status}
                    category={categoriesById.get(status.budget.categoryId)}
                    notSynced={notSynced}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </SectionBody>
    </Section>
  );
}
