"use client";

import * as React from "react";
import Link from "next/link";
import { CaretLeftIcon, ClockIcon, RepeatIcon } from "@/components/icons";
import { Amount } from "@/components/ui/amount";
import { CADENCE_LABELS } from "@/components/cadence-labels";
import { toLocalDate } from "@/components/transactions/days";
import { cn } from "@/lib/utils";
import type { YearMonth } from "@/components/reports/format";
import type { SectionLoad } from "./load";
import { Bone, ListCard, ListSkeletonRows, ROW, Section, SectionBody, SectionEmpty } from "./parts";
import {
  UPCOMING_SECTION_ID,
  moreChargesLabel,
  relativeDayLabel,
  upcomingGroups,
  type UpcomingForecast,
  type UpcomingGroupView,
  type UpcomingRow,
} from "./view";

const SHORT_DATE = new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "short" });

function dateLabel(iso: string): string {
  return SHORT_DATE.format(toLocalDate(iso));
}

const GROUP_HEAD = "bg-muted text-body flex min-h-11 items-center justify-between gap-3 px-4 py-2";

/** The hero's equation note says "שמאחרים להגיע"; keep the two worded alike. */
const LATE_LABEL = "מאחר להגיע";

// The declared return type makes a `when` kind with no case a type error.
function When({ row }: { row: UpcomingRow }): React.JSX.Element {
  switch (row.when.kind) {
    case "late":
      return (
        <>
          {dateLabel(row.when.date)} ·{" "}
          <span className="text-attention-text inline-flex items-center gap-1 font-medium">
            <ClockIcon weight="fill" className="size-3.5" />
            {LATE_LABEL}
          </span>
        </>
      );
    case "awaiting-category":
      return <>ירד, ממתין לקטגוריה</>;
    case "on":
      return <>{relativeDayLabel(row.when.inDays) ?? dateLabel(row.date)}</>;
    case "date":
      return <>{dateLabel(row.date)}</>;
  }
}

/**
 * Live recurring series in two groups (#353): "עוד החודש" is exactly the
 * month outlook's recurring still due (its count and subtotal are the hero's
 * קבועים and the recurring insight's), "בהמשך" the other series charging
 * within the 31-day horizon. Amounts are rolling averages; every figure is
 * the endpoint's, and no total spans both groups.
 */
export function UpcomingSection({
  load,
  today,
  month,
}: {
  load: SectionLoad<UpcomingForecast>;
  /** The home calendar day on the screen's clock. */
  today: string;
  month: YearMonth;
}) {
  return (
    <Section
      id={UPCOMING_SECTION_ID}
      title="חיובים קבועים קרובים"
      link={{ label: "מנויים", href: "/subscriptions" }}
    >
      <SectionBody
        load={load}
        what="החיובים הקרובים"
        skeleton={
          <ListCard>
            <li className={GROUP_HEAD}>
              <span className="text-body">
                <Bone className="w-24" />
              </span>
            </li>
            <ListSkeletonRows rows={3} />
          </ListCard>
        }
      >
        {(data) => <UpcomingList forecast={data} today={today} month={month} />}
      </SectionBody>
    </Section>
  );
}

function GroupHead({ group }: { group: UpcomingGroupView }) {
  return (
    <li className={GROUP_HEAD}>
      <span className="text-muted-foreground font-medium">
        {group.label} ({group.count})
      </span>
      <Amount
        amount={group.total}
        colorize={false}
        fractionDigits={0}
        className="font-bold whitespace-nowrap"
      />
    </li>
  );
}

/** A late charge opens its row in Subscriptions, where it can be settled (#444). */
function ChargeRow({ row }: { row: UpcomingRow }) {
  if (row.when.kind !== "late") {
    return (
      <li className={ROW}>
        <ChargeCells row={row} />
      </li>
    );
  }
  return (
    <li>
      <Link
        href={`/subscriptions#charge-${row.id}`}
        className={cn(
          ROW,
          "press hover:bg-muted focus-visible:ring-ring/50 outline-none focus-visible:ring-3 focus-visible:ring-inset",
        )}
      >
        <ChargeCells row={row} />
        <CaretLeftIcon className="text-muted-foreground size-4 shrink-0" />
      </Link>
    </li>
  );
}

function ChargeCells({ row }: { row: UpcomingRow }) {
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-body truncate font-medium">{row.displayName ?? row.merchant}</span>
        <span className="text-caption text-muted-foreground mt-0.5 truncate">
          {CADENCE_LABELS[row.cadence]} · <When row={row} />
        </span>
      </span>
      <Amount
        amount={row.amount}
        colorize={false}
        fractionDigits={0}
        className="text-body shrink-0 font-semibold whitespace-nowrap"
      />
    </>
  );
}

function UpcomingList({
  forecast,
  today,
  month,
}: {
  forecast: UpcomingForecast;
  today: string;
  month: YearMonth;
}) {
  const { groups, hidden } = upcomingGroups(forecast, today, month);
  if (groups.length === 0) {
    return (
      <SectionEmpty
        icon={<RepeatIcon weight="duotone" className="size-6" />}
        heading="אין חיובים קבועים צפויים"
        explainer="מנויים וחיובים שחוזרים כל חודש יופיעו כאן לפני שהם יורדים."
      />
    );
  }
  return (
    <ListCard>
      {groups.map((group) => (
        <React.Fragment key={group.key}>
          <GroupHead group={group} />
          {group.rows.map((row) => (
            <ChargeRow key={row.id} row={row} />
          ))}
        </React.Fragment>
      ))}
      {hidden > 0 && (
        <li>
          <Link
            href="/subscriptions"
            className="press text-body text-primary hover:bg-muted focus-visible:ring-ring/50 flex min-h-11 items-center justify-center gap-1 px-4 font-semibold outline-none focus-visible:ring-3 focus-visible:ring-inset"
          >
            {moreChargesLabel(hidden)}
            <CaretLeftIcon className="size-4" />
          </Link>
        </li>
      )}
    </ListCard>
  );
}
