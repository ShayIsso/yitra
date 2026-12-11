"use client";

import * as React from "react";
import { StorefrontIcon } from "@/components/icons";
import { Amount } from "@/components/ui/amount";
import type { TopMerchant } from "@/lib/analytics";
import type { SectionFigures } from "../outlook-view";
import type { SectionLoad } from "./load";
import { Bone, ListCard, Section, SectionBody, SectionEmpty, SectionNotSynced } from "./parts";
import { merchantBarPercents, merchantsView } from "./view";

const MERCHANT_ROW = "flex min-h-12 items-center gap-3 px-4 py-2.5";
const SKELETON_ROWS = 5;

function MerchantRow({ merchant, percent }: { merchant: TopMerchant; percent: number }) {
  return (
    <li className={MERCHANT_ROW}>
      <span className="text-body min-w-0 flex-1 truncate">{merchant.merchant}</span>
      <span
        aria-hidden="true"
        className="bg-muted h-1.5 w-12 shrink-0 overflow-hidden rounded-full sm:w-20"
      >
        <span
          className="bg-bar-strong block h-full rounded-full"
          style={{ width: `${percent}%` }}
        />
      </span>
      {/* Neutral: the list is money out by definition, so a sign colour would only be noise. */}
      <Amount
        amount={merchant.amount}
        colorize={false}
        fractionDigits={0}
        className="text-body shrink-0 font-semibold whitespace-nowrap"
      />
    </li>
  );
}

/**
 * The month's biggest merchants by net spend. The server ranks them and
 * applies the spend floor (a merchant netting ≤ 0 is absent) and the
 * settlement-lump exclusions; this only draws the list. It waits as the
 * skeleton while the month's sync fact is unknown, and while nothing of the
 * month has synced says so in place of the list (#392).
 */
export function MerchantsSection({
  load,
  figures,
}: {
  load: SectionLoad<TopMerchant[]>;
  figures: SectionFigures;
}) {
  const { last } = load;
  const skeletonRows = last && last.length > 0 ? last.length : SKELETON_ROWS;
  const view = merchantsView(figures, load.data);
  return (
    <Section title="בתי עסק מובילים">
      <SectionBody
        load={{ ...load, last: null, data: view.kind === "wait" ? null : view }}
        what="בתי העסק המובילים"
        skeleton={
          <ListCard>
            {Array.from({ length: skeletonRows }, (_, i) => (
              <li key={i} className={MERCHANT_ROW}>
                <span className="text-body flex-1">
                  <Bone className="w-28" />
                </span>
                <span className="text-body">
                  <Bone className="w-16" />
                </span>
              </li>
            ))}
          </ListCard>
        }
      >
        {(shown) =>
          shown.kind === "unsynced" ? (
            <SectionNotSynced text={shown.text} />
          ) : (
            <MerchantList merchants={shown.merchants} />
          )
        }
      </SectionBody>
    </Section>
  );
}

function MerchantList({ merchants }: { merchants: TopMerchant[] }) {
  const percents = React.useMemo(() => merchantBarPercents(merchants), [merchants]);
  if (merchants.length === 0) {
    return (
      <SectionEmpty
        icon={<StorefrontIcon weight="duotone" className="size-6" />}
        heading="אין הוצאות בבתי עסק החודש"
        explainer="כשיצטברו הוצאות מסווגות בחודש הזה, בתי העסק הגדולים יופיעו כאן."
      />
    );
  }
  return (
    <ListCard>
      {merchants.map((m, i) => (
        <MerchantRow key={`${m.merchant}-${i}`} merchant={m} percent={percents[i]} />
      ))}
    </ListCard>
  );
}
