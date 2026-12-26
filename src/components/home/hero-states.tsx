"use client";

import * as React from "react";
import Link from "next/link";
import { BankIcon, CaretDownIcon, WarningCircleIcon } from "@/components/icons";
import { Amount } from "@/components/ui/amount";
import { settingsSectionHref } from "@/components/settings/sections";
import { cn } from "@/lib/utils";
import { syncDayLabel } from "./freshness";
import { monthName, type HomeMonth } from "./month";
import {
  activeHeadline,
  closedNote,
  closedVerdict,
  dueLine,
  equationTerms,
  notSyncedYetLine,
  paceLine,
  projectedOverLine,
  spentSoFar,
  type ActiveOutlook,
  type ClosedOutlook,
  type DueLine,
  type DueLineCharge,
  type EquationTerm,
  type OutlookOf,
  type ProjectedOverLine,
} from "./outlook-view";

type OpenOutlook = OutlookOf<"no-target"> | OutlookOf<"thin-history">;

/*
 * The hero's bodies, one per month-outlook state. Every money figure is a
 * field the outlook returned, rendered through <Amount>; nothing is computed
 * here. The display step is used once per state: the one figure that answers
 * the question.
 */

/** A light action on the dark hero; the paper-on-teal pair is the hero's own AA pair. */
export const HERO_BUTTON =
  "press bg-hero-foreground text-hero text-body inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 font-semibold outline-none hover:bg-hero-muted focus-visible:ring-3 focus-visible:ring-hero-foreground/60";
export const HERO_QUIET_BUTTON =
  "press text-body text-hero-foreground inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 outline-none hover:bg-hero-foreground/10 focus-visible:ring-3 focus-visible:ring-hero-foreground/60";

/**
 * Whole shekels in the surrounding ink. On the hero, pos/neg are not checked
 * on the teal; on the home cards the sign is told in words.
 */
export function HeroAmount(props: { amount: number; className?: string }) {
  return <Amount {...props} colorize={false} fractionDigits={0} />;
}

const FIGURE_ROW = "mt-2 flex flex-wrap items-baseline gap-x-3";

function Figure({ amount, children }: { amount: number; children?: React.ReactNode }) {
  return (
    <p className={FIGURE_ROW}>
      <Amount amount={amount} size="display" colorize={false} fractionDigits={0} />
      {children}
    </p>
  );
}

/**
 * No figure, in the figure's slot and type step so the body keeps its height;
 * the line under it says why. In the figure's ink at regular weight: muted,
 * or at the display step's heavy weight, the dash draws as a filled block
 * that reads as a loading placeholder.
 */
function FigureDash() {
  return (
    <p className={FIGURE_ROW}>
      <span aria-hidden="true" className="text-display font-normal">
        —
      </span>
    </p>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-lead flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 font-medium">
      {children}
    </div>
  );
}

function AsOf({ asOf, nowMs }: { asOf: string; nowMs: number }) {
  return (
    <p className="text-hero-muted text-body mt-1">
      נכון לסנכרון האחרון · {syncDayLabel(asOf, nowMs)}
    </p>
  );
}

function EstimateTag() {
  return (
    <span className="bg-hero-foreground/10 text-hero-muted text-caption rounded-full px-2 py-0.5 font-medium">
      הערכה
    </span>
  );
}

const TERM_LABEL: Record<EquationTerm["term"], string> = {
  target: "יעד",
  spent: "יצא",
  due: "קבועים",
  remaining: "נשאר",
};

type Term = EquationTerm["term"];

/** A text-height placeholder on the hero: an nbsp in the real type step, so the line box matches exactly. */
export function HeroBone({ className }: { className: string }) {
  return (
    <span className={cn("bg-hero-foreground/10 inline-block animate-pulse rounded-lg", className)}>
      &nbsp;
    </span>
  );
}

/*
 * The equation and its skeleton share this row, so the swap to content moves
 * nothing. Below `sm`, and from `lg` where the hero's start column is narrow
 * again (#366), the row always breaks before קבועים, or before the result
 * when קבועים isn't in it: two rows whatever the amounts' widths, which the
 * skeleton can't know. The break's own empty line takes a row gap, hence the
 * halved gap there.
 */
const EQUATION_ROW = "mt-4 flex flex-wrap items-center gap-x-1.5 gap-y-1 sm:gap-y-2 lg:gap-y-1";
// Tight enough that two five-digit terms share a row at 360px.
const EQUATION_PILL = "flex items-baseline gap-1 rounded-full px-2.5 py-1";

function TermSlot({
  term,
  breakBefore,
  pill,
}: {
  term: Term;
  breakBefore: boolean;
  pill: React.ReactNode;
}) {
  return (
    <>
      {breakBefore && <li aria-hidden="true" className="h-0 basis-full sm:hidden lg:block" />}
      <li className="flex items-center gap-1.5">
        {term !== "target" && (
          <span aria-hidden="true" className="text-hero-muted">
            {term === "remaining" ? "=" : "−"}
          </span>
        )}
        {pill}
      </li>
    </>
  );
}

/**
 * Pill widths in the equation's order for a pill with no figure: the
 * skeleton's, and a term not synced yet, so the row doesn't move when the
 * figures arrive.
 */
const BONE_WIDTH: Record<Term, string> = {
  target: "w-26",
  spent: "w-24",
  due: "w-28",
  remaining: "w-26",
};

/** Always on view (#363): the figure is read against the terms it came from. */
function Equation({ terms, month }: { terms: EquationTerm[]; month: HomeMonth }) {
  const hasDue = terms.some((t) => t.term === "due");
  return (
    <ol
      aria-label={hasDue ? "יעד פחות יצא פחות קבועים שווה נשאר" : "יעד פחות יצא שווה נשאר"}
      className={EQUATION_ROW}
    >
      {terms.map((t) => (
        <TermSlot
          key={t.term}
          term={t.term}
          breakBefore={t.term === (hasDue ? "due" : "remaining")}
          pill={
            <span
              className={cn(
                EQUATION_PILL,
                t.term === "remaining"
                  ? "bg-hero-foreground/15 ring-hero-foreground/25 ring-1"
                  : "bg-hero-foreground/10",
                "unsynced" in t && BONE_WIDTH[t.term],
              )}
            >
              <span className={cn("text-caption", t.term !== "remaining" && "text-hero-muted")}>
                {TERM_LABEL[t.term]}
                {t.term === "due" && t.count > 0 && ` (${t.count})`}
              </span>
              {"unsynced" in t ? (
                <>
                  {/* The amount's ink, not muted: hero-muted fails AA on the result term's /15 tint. */}
                  <span aria-hidden="true" className="text-body font-semibold">
                    —
                  </span>
                  <span className="sr-only">{notSyncedYetLine(month)}</span>
                </>
              ) : (
                <HeroAmount amount={t.amount} className="text-body font-semibold" />
              )}
            </span>
          }
        />
      ))}
    </ol>
  );
}

/** The equation's placeholder for the hero skeleton: the same row, its pills in the same type steps. */
export function EquationSkeleton() {
  return (
    <ol className={EQUATION_ROW}>
      {(Object.keys(BONE_WIDTH) as Term[]).map((term) => (
        <TermSlot
          key={term}
          term={term}
          breakBefore={term === "due"}
          pill={
            <span
              className={cn(EQUATION_PILL, "bg-hero-foreground/10 animate-pulse", BONE_WIDTH[term])}
            >
              <span className="text-caption">&nbsp;</span>
              <span className="text-body font-semibold">&nbsp;</span>
            </span>
          }
        />
      ))}
    </ol>
  );
}

function EquationNotes({ terms }: { terms: EquationTerm[] }) {
  const [open, setOpen] = React.useState(false);
  const regionId = React.useId();
  const due = terms.find((t) => t.term === "due");

  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((v) => !v)}
        className={cn(HERO_QUIET_BUTTON, "-ms-3")}
      >
        איך זה מחושב
        <CaretDownIcon
          className={cn(
            "size-4 transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      <ul
        id={regionId}
        hidden={!open}
        className="text-hero-muted text-caption mt-2 flex max-w-prose list-none flex-col gap-1 text-pretty"
      >
        <li>
          יצא: הוצאות נטו שדווחו עד הסנכרון האחרון. לא כולל תנועות עם תאריך עתידי ולא את חיוב כרטיס
          האשראי החודשי המרוכז, שהתנועות שלו כבר נספרות אחת אחת.
        </li>
        {due && due.term === "due" ? (
          <li>
            קבועים: חיובים קבועים שעוד צפויים החודש
            {due.late > 0 && `, כולל ${due.late} שמאחרים להגיע`}.
          </li>
        ) : (
          <li>
            החריגה היא רק מה שכבר יצא מעבר ליעד. חיובים קבועים שעוד צפויים החודש לא נכללים בה.
          </li>
        )}
      </ul>
    </div>
  );
}

/**
 * Coral marks only the warning glyph, as in the hero forecast's crossing
 * sentence: coral text on the hero fails AA in the light theme. From `lg` the
 * forecast beside the figure states the distance (#366), so it is dropped
 * there and the two never state it twice side by side.
 */
function ProjectedOver({ line }: { line: ProjectedOverLine }) {
  return (
    <p className="text-body mt-2 flex items-start gap-2 text-pretty tabular-nums">
      <WarningCircleIcon weight="fill" className="text-attention mt-0.5 size-4 shrink-0" />
      <span>
        {line.excludes}
        <span className="lg:hidden">
          {" · "}
          {/* Wraps whole onto its own line before it splits. */}
          <span className="inline-block">
            {`${line.basis} ≈ `}
            <HeroAmount amount={line.amount} /> {line.words}
          </span>
        </span>
      </span>
    </p>
  );
}

/** Worded as the upcoming section words the same states. */
const DUE_STATUS: Record<DueLineCharge["status"], string | null> = {
  due: null,
  late: "מאחר להגיע",
  "awaiting-category": "ירד, ממתין לקטגוריה",
};

/** The charges still due, by name, under an overage; whether it counts them comes first. */
function DueCharges({ line }: { line: DueLine }) {
  return (
    <p className="text-body mt-2 text-pretty tabular-nums">
      {line.included ? "כולל חיובים קבועים שעוד צפויים" : "לא כולל חיובים קבועים שעוד צפויים"}
      {/* With one charge its own amount is the total. */}
      {line.charges.length > 1 && (
        <>
          , <HeroAmount amount={line.total} />
        </>
      )}
      {": "}
      {line.charges.map((c, i) => (
        <React.Fragment key={c.id}>
          {i > 0 && " · "}
          {/* The name may wrap; it is the bank's descriptor when the user set none. */}
          <span className="font-medium">
            <bdi>{c.name}</bdi> <HeroAmount amount={c.amount} />
          </span>
          {DUE_STATUS[c.status] !== null && (
            <span className="text-hero-muted">, {DUE_STATUS[c.status]}</span>
          )}
        </React.Fragment>
      ))}
      {line.more > 0 && ` · ועוד ${line.more}`}
    </p>
  );
}

const HEADLINE_LABEL = {
  over: "חרגת מהיעד החודש",
  "heading-over": "צפויה חריגה מהיעד החודש",
  remaining: "נשאר מיעד ההוצאות",
  unsynced: "נשאר מיעד ההוצאות",
} as const;

/** The active month's whole answer (figure, equation, notes) as one block; from `lg` the hero's start column. */
export function ActiveBody({
  outlook,
  month,
  nowMs,
}: {
  outlook: ActiveOutlook;
  month: HomeMonth;
  nowMs: number;
}) {
  const headline = activeHeadline(outlook);
  const over = headline.kind === "over" || headline.kind === "heading-over";
  const terms = equationTerms(outlook);
  const line = paceLine(outlook, month);
  const overLine = projectedOverLine(outlook, month);
  const due = dueLine(outlook);
  return (
    <div className="flex flex-col">
      <Label>
        {over && <WarningCircleIcon weight="fill" className="size-5" />}
        {HEADLINE_LABEL[headline.kind]}
        {/* Beside a dash nothing is being estimated; what was spent past the target is a fact. */}
        {(headline.kind === "remaining" || headline.kind === "heading-over") && <EstimateTag />}
      </Label>
      {over ? (
        <Figure amount={headline.overBy}>
          <span className="text-title font-semibold">מעל היעד</span>
        </Figure>
      ) : headline.kind === "remaining" ? (
        <Figure amount={headline.amount} />
      ) : (
        <FigureDash />
      )}
      {overLine !== null && <ProjectedOver line={overLine} />}
      {due !== null && <DueCharges line={due} />}
      <p className="text-lead mt-3 tabular-nums">
        {line.kind === "over" ? (
          "כל הוצאה נוספת החודש מגדילה את החריגה"
        ) : line.kind === "heading-over" ? (
          "הוצאות שוטפות שעוד יבואו יגדילו את החריגה"
        ) : line.kind === "unsynced" ? (
          line.text
        ) : (
          <>
            ≈ <HeroAmount amount={line.perDay} /> ליום
            <span className="text-hero-muted">
              {line.daysLeft === 1 ? " · היום האחרון בחודש" : ` · עוד ${line.daysLeft} ימים`}
            </span>
          </>
        )}
      </p>
      <AsOf asOf={outlook.asOf} nowMs={nowMs} />
      <Equation terms={terms} month={month} />
      <EquationNotes terms={terms} />
    </div>
  );
}

function SpentSoFarFigure({ outlook, month }: { outlook: OpenOutlook; month: HomeMonth }) {
  const view = spentSoFar(outlook, month);
  return (
    <>
      <Label>יצא עד עכשיו החודש</Label>
      {view.kind === "spent" ? (
        <Figure amount={view.amount} />
      ) : (
        <p className="text-hero-muted text-lead mt-2">{view.text}</p>
      )}
    </>
  );
}

const WITH_A_TARGET = "עם יעד אפשר לראות כמה נשאר מיעד ההוצאות.";
const NO_TARGET_NOTE = `עוד אין יעד הוצאות חודשי. ${WITH_A_TARGET}`;

const NOTE =
  "bg-hero-foreground/10 mt-5 flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between";

export function NoTargetBody({
  outlook,
  month,
  nowMs,
  onSetTarget,
}: {
  outlook: OutlookOf<"no-target">;
  month: HomeMonth;
  nowMs: number;
  onSetTarget: () => void;
}) {
  return (
    <div className="flex flex-col">
      <SpentSoFarFigure outlook={outlook} month={month} />
      {outlook.usualMonth !== null && (
        <p className="text-lead mt-3">
          בחודש רגיל יוצאות אצלך בערך <HeroAmount amount={outlook.usualMonth} />
        </p>
      )}
      <AsOf asOf={outlook.asOf} nowMs={nowMs} />
      <div className={NOTE}>
        <p className="text-body max-w-prose text-pretty">
          {outlook.suggestedTarget !== null ? (
            <>
              עוד אין יעד הוצאות חודשי. לפי החודשים האחרונים, יעד של{" "}
              <HeroAmount amount={outlook.suggestedTarget} className="font-semibold" /> נראה מתאים.{" "}
              {WITH_A_TARGET}
            </>
          ) : (
            NO_TARGET_NOTE
          )}
        </p>
        <button type="button" onClick={onSetTarget} className={cn(HERO_BUTTON, "shrink-0")}>
          {outlook.suggestedTarget !== null ? "בדיקת היעד המוצע" : "קביעת יעד"}
        </button>
      </div>
    </div>
  );
}

export function ThinHistoryBody({
  outlook,
  month,
  nowMs,
  onSetTarget,
}: {
  outlook: OutlookOf<"thin-history">;
  month: HomeMonth;
  nowMs: number;
  onSetTarget: () => void;
}) {
  return (
    <div className="flex flex-col">
      <SpentSoFarFigure outlook={outlook} month={month} />
      <AsOf asOf={outlook.asOf} nowMs={nowMs} />
      <div className={NOTE}>
        {/* Why there is no estimate yet is the forecast section's to say, right below. */}
        <p className="text-body max-w-prose text-pretty">{NO_TARGET_NOTE}</p>
        <button
          type="button"
          onClick={onSetTarget}
          className={cn(
            HERO_QUIET_BUTTON,
            "decoration-hero-foreground/40 shrink-0 underline underline-offset-4",
          )}
        >
          קביעת יעד חודשי
        </button>
      </div>
    </div>
  );
}

function ClosedSentence({ outlook, month }: { outlook: ClosedOutlook; month: HomeMonth }) {
  const verdict = closedVerdict(outlook);
  const name = monthName(month);
  const by = <HeroAmount amount={verdict.by} className="font-semibold" />;
  const head =
    verdict.balance === "surplus" ? (
      <>
        ב{name} נכנס יותר ממה שיצא, ב־{by}
      </>
    ) : verdict.balance === "deficit" ? (
      <>
        ב{name} יצא יותר ממה שנכנס, ב־{by}
      </>
    ) : verdict.balance === "even" ? (
      <>ב{name} ההכנסות וההוצאות התקזזו</>
    ) : (
      <>לא נרשמו הכנסות או הוצאות ב{name}</>
    );
  const target =
    verdict.target === null ? null : "over" in verdict.target ? (
      <>
        , וההוצאות עברו את היעד ב־
        <HeroAmount amount={verdict.target.over} className="font-semibold" />
      </>
    ) : (
      <>
        , וההוצאות נשארו בתוך היעד של{" "}
        <HeroAmount amount={verdict.target.within} className="font-semibold" />
      </>
    );
  return (
    <p className="text-lead mt-3 max-w-prose text-pretty">
      {head}
      {target}.
    </p>
  );
}

export function ClosedBody({
  outlook,
  month,
  nowMs,
}: {
  outlook: ClosedOutlook;
  month: HomeMonth;
  nowMs: number;
}) {
  const empty = closedVerdict(outlook).balance === "empty";
  const note = closedNote(outlook, month);
  return (
    <div className="flex flex-col">
      <Label>{`סיכום ${monthName(month)}`}</Label>
      {!empty && <Figure amount={outlook.net} />}
      <ClosedSentence outlook={outlook} month={month} />
      {!empty && (
        <p className="text-hero-muted text-body mt-1 tabular-nums">
          הכנסות <HeroAmount amount={outlook.income} /> · הוצאות{" "}
          <HeroAmount amount={outlook.expenses} />
        </p>
      )}
      {note !== null && <p className="text-hero-muted text-body mt-1 text-pretty">{note}</p>}
      <AsOf asOf={outlook.asOf} nowMs={nowMs} />
    </div>
  );
}

export function NoConnectionBody() {
  return (
    <div className="flex flex-col items-start gap-4">
      <span className="bg-hero-foreground/10 grid size-12 place-items-center rounded-full">
        <BankIcon weight="duotone" className="size-6" />
      </span>
      <div className="flex flex-col gap-2">
        <h3 className="text-title font-semibold">נתחיל בחיבור הבנק הראשון</h3>
        <p className="text-hero-muted text-body max-w-prose text-pretty">
          Yitra מושכת את התנועות מהבנק ומכרטיסי האשראי, ומכאן תראו בכל חודש כמה יצא וכמה נשאר. פרטי
          ההתחברות נשמרים מוצפנים, רק אצלכם.
        </p>
      </div>
      <Link href={settingsSectionHref("accounts")} className={HERO_BUTTON}>
        חיבור בנק או כרטיס אשראי
      </Link>
    </div>
  );
}
