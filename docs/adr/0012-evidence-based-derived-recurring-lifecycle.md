# 0012 — Evidence-based, derived recurring lifecycle

**Status:** accepted (2026-08-02, #192 grilling session)

A recurring series' life or death is judged **only from transaction evidence** — the most recent
money-out transaction that is the same `merchant identity` as the series' `merchant`
(`sameMerchant` in `transaction-matching`) — and the verdict is **derived at read time, never
persisted**. A series is **live** when its last observed matching charge is within 1.5× its
cadence interval of today (the same multiplier and
`dormancyThreshold` basis the dormant/missed anomaly detectors use); otherwise it is **dead**. The
stored `next_expected_date` column is demoted to a detection-time display artifact: detection keeps
writing it, but no lifecycle, anomaly, or forecast consumer may read it.

## Why not the obvious alternatives

- **Rolling `next_expected_date` forward (the naive fix for #192)** fabricates future charges for
  cancelled series — the exact defect the issue exists to kill.
- **Judging life from the stored date** fails in _both_ directions on real data: the upsert key
  `(merchant, cadence)` is stable, but before #237 unified detection and evidence matching onto one
  `merchant identity` predicate, the descriptor form it was fingerprinted on could drift — a series
  whose charges continued under a drifted descriptor went dead on false silence (false-dead) —
  while a cancelled series keeps its historical detection forever (false-alive). Evidence-based
  classification got all live rows right where date-based misclassified a genuinely active series
  (see #192 decision record).
- **Persisting the death verdict (auto-writing `status`)** breaks the store invariant that upsert
  never overwrites status ("never silently resurrect"): an auto-cancelled series whose charges
  resume can never come back without a provenance column (who cancelled — user or machine?), i.e. a
  schema change and a second lifecycle. A derived verdict is self-healing: evidence reappears, the
  series is live again. Explicit **user cancel remains the only persisted death**.

## Consequences

- `active` in the `status` column no longer means "alive"; it means "not user-retired". Liveness is
  a computed property. Rows for dead-but-uncancelled series legitimately remain `active` and are
  surfaced as dormant alerts for the owner to adjudicate.
- Every lifecycle consumer must share the one evidence basis and the one 1.5× constant: the
  upcoming-charges forecast, `detectDormant`, `detectMissedPayments`, and the subscriptions page.
  A consumer left on the stored date reintroduces cross-page contradictions (a series simultaneously
  "dormant" and "upcoming").
- Forecast outputs (projected date = last observed charge + cadence; expected amount = rolling
  average of recent observed charges) are computed from the same evidence scan, not from stored
  columns.
- Liveness matching is amount-agnostic by design: a price change must not kill a series. The cost —
  any merchant-matching purchase keeps a series alive — is accepted; habitual false-positive series
  die by user dismissal, not by lifecycle.
- Descriptor instability (a merchant whose description mutates per charge) was the known blind
  spot: evidence-matching only saw the descriptor form detection fingerprinted, so a series whose
  charges continued under a drifted descriptor went dead on false silence. Closed by #237, which
  moved both detection clustering and evidence matching onto one shared `merchant identity`
  predicate (`sameMerchant` in `transaction-matching`) — the two can no longer disagree about which
  charges belong to a series.

## Clarification 2026-08-04

The "Judging life from the stored date" bullet above originally stated the upsert key as
`(merchant, amountBucket, cadence)` and attributed false-dead rows partly to amount variance
drifting that key. That claim was factually wrong: `src/lib/recurring-detection/fingerprint.ts`
fingerprints `(merchant, cadence)` only — amount is deliberately excluded from the start, because
`expectedAmount` is a rolling average that drifts sync-to-sync and any fixed amount bucket has
boundary-straddle (two amounts within the ±10% match tolerance can fall either side of a bucket
edge). Amount variance cannot fork or freeze a row.

The bullet has been corrected above to name the genuine false-dead mechanism: descriptor
instability, the same blind spot the Consequences section documents as closed by #237. This
correction does not change the ADR's decision — evidence-based, derived liveness remains the
chosen design — only the "why not the stored date" bullet's amount-drift claim was wrong. Tracked
by #239.

## Note 2026-12-03: projected dates and the current month (#353)

The forecast's projected date (last observed charge + cadence interval) is unchanged, and so is
the liveness decision above. What changed is where the day interval is allowed to speak: it
drifts across month ends (a charge on Jan 31 projects to Mar 2, one on the 1st of a 31-day month
onto the 31st), so on the home screen whether a live series is due in the current month, and on
which day, is the calendar rule in CONTEXT.md `recurring due this month` (last charge plus the
cadence in calendar months, the day clamped). The projection dates only charges beyond the
current month, in the home upcoming section's "בהמשך" group; a projection that would land inside
the month takes the calendar due date instead. Liveness for those surfaces is judged on the home
calendar day.

## Note 2026-12-11: evidence is amount- and reversal-aware (#381)

Two definitions of "which postings are this series' charges" had grown apart: the evidence
matcher behind liveness, the forecast and the anomaly detectors, and the due rule's own
merchant filter. Neither knew reversals, and both took any same-merchant row: a ₪50 row beside a
reversed ₪4,000 charge read as the charge's arrival. There is now one pure function,
`seriesCharges`, and every consumer reads it: same `merchant identity`, then not a `reversed
posting` as of today, then within a factor of 2.5 either way, bounds included, of the median of
the series' previous up to 3 postings unreversed as of today (CONTEXT.md `series charge`). The
due rule also hands on the month's postings reversed as of today that are in band of that same
reference, for the month outlook to judge as of its data day. The evidence read carries the
expense-typed credits, so a debit reversed in the next month's first days is no evidence. The
observed amount is the mean of the last 3 accepted postings; the subscriptions page still shows
the stored `expectedAmount`.

This amends the Consequences bullet "Liveness matching is amount-agnostic": a price change within
the band (a doubling included) still never kills a series, far outside the 15% price-change alert,
but a posting outside it is not evidence. The reference is the postings' own median, not the
stored `expectedAmount` (which can be stale) nor a mean of accepted postings (which drifts and can
lock a series out after one outlier).

Accepted consequences (the rulings:
[#381 decision](https://github.com/ShayIsso/yitra/issues/381#issuecomment-7631839481) and its
[correction](https://github.com/ShayIsso/yitra/issues/381#issuecomment-7632663764)):

- A same-merchant stray within the band still counts as an arrival. No band can tell a one-off at
  a similar price from the real charge.
- A price change beyond 2.5× reads as not arrived for the first two postings at the new price,
  then the reference catches up; a monthly series can read dormant in between, and detection then
  sees a new price regime.
- A reversed charge has the lifecycle of a charge that never arrived: due, then late, then a
  missed payment once the grace days pass, then dormant at the death threshold, and a dormant
  series leaves the due rule and the forecast.
- Once the series is dormant, the reversed debit and its credit are ordinary rows in the month
  outlook's stale-data-day projection, under the existing rule for a purchase refunded after the
  data day. Today's liveness wins over the data-day view.
- Two amounts at one merchant more than 2.5× apart: until #242 changes the fingerprint grain, the
  reference follows whichever is more frequent among the last three postings. When they strictly
  alternate neither is followed and the series reads dormant. A stray more frequent than the charge
  is followed, so a small same-merchant row is kept from counting as the arrival only while such
  rows are rarer than the charge. Either way the stored amount can raise a price-change alert.
- The reversal pairing has no merchant condition: another merchant's refund of an equal amount in
  the same category can mark a series' charge reversed, and that charge then also stops counting
  as liveness evidence.
- With exactly two previous postings the reference is their midpoint, so a young series can lose a
  real month.

## Note 2026-12-11: silence is measured up to the data (#401)

The decision above measures a series' silence "of today". Silence is evidence only on days the
data covers, so it now runs from the last series charge to the Israel calendar day of the oldest
of the connected institutions' latest successful syncs (the month outlook's "as of", one read:
`getOldestSuccessfulSyncDay`), capped at today. Days after that sync are unknown, not silent, the
same reading #400 gave "late". A gap between syncs can't make a series a missed payment or dormant,
so it can't drop the series from the due rule, the upcoming section or the forecast; with no
successful sync at all nothing is either. The evidence window ends there too: a liveness read takes
the 18 months before the sync day (`evidenceAsOf`), not before today, or an annual series' last
charge would age out of it during the gap and read as a series with no evidence. Detection, which
runs right after a sync, still reads back from now. Synced today, every result is what it was.

Two days, never mixed. `SyncDay` in `src/lib/calendar` is an object, not a `Date` or a day string, so
one can't be passed for the other by accident:

- **The sync day** for silence: liveness, `detectMissedPayments`, `detectDormant` and, through
  them, the subscriptions page, the attention anomaly count, the due rule's liveness check and the
  recurring forecast. The pure functions take it as an input; their callers read it.
- **Today** (the home calendar day) for the reversal view (a credit already in the data has
  reversed its debit whatever day the data reaches, #381), the forecast's 31-day horizon, the
  subscriptions page's "next charge in N days", and the due rule's calendar.

A reversed charge keeps the lifecycle of a charge that never arrived (#381), now measured up to
the sync day like any other silence.

On the subscriptions page a projected charge before today is either in the synced data ("היה
צפוי ב-…", neutral) or after the sync day ("לא סונכרן מאז …", muted, no alert, not in the
attention count). The page no longer says "late" for its projection: "late" is the due rule's
calendar verdict, and near a month end the day-interval projection and the calendar disagree
about the same series.

## Note 2026-12-12: a charge listed ahead is the next payment (#416)

A card can list a charge ahead of its date: the row is in the data now, dated after today. The
projected date above ("last observed charge + cadence") read such a row as the series' last charge,
so the subscriptions page named a future date as a past charge and put the next payment a whole
cycle after it. A series charge dated after today (the home calendar day; one dated today has
happened) is now the series' **next** payment: the projected date is the earliest such charge's
day, and only with none is it the last charge plus the cadence interval, as before. "Last charged"
names the latest series charge dated on or before today. On the home screen "בהמשך" dates a series
by the charge the bank lists after the month's end the same way; the due rule's verdict and its
day for the current month are unchanged.

Liveness is untouched: silence still runs from the most recent series charge, listed ahead or not,
so a charge the bank already lists keeps its series live, and nothing reads as missed or dormant
because of it. The forecast's 31-day horizon now measures to the listed day, so a series whose
listed charge is further out than that is left out of the forecast until the day comes within it.

## Note 2026-12-26: a charge the user says was paid another way (#444)

Evidence recognises a charge by its merchant, so one paid by another method (a transfer instead of
a standing order) never arrived: the series read as late, then missed, then dormant, and the only
answers were to pause or cancel a series that is still running.

The user can now link the transaction that paid it (`recurring_payments`). This doesn't bring back
a stored verdict: the link adds a charge to the evidence, and the lifecycle is still derived from
that evidence. `seriesCharges` stays the one owner, so every reader sees the charge at once, and
undoing the link (offered for at least two cadences) restores exactly what the evidence said before.

- **One-time.** The link names a transaction, not a payment method. Remembering the method was
  rejected: a transfer's descriptor often names a person, and later transfers to them may be
  something else.
- **Never automatic.** Category and amount only order the offer. A wrong automatic link would hide
  a bill that really is unpaid.
- **A table, not a column on `transactions`.** `recurring_expenses` already references
  `transactions`, so a column would make the two tables reference each other.

## Note 2026-12-26: a payment made another way settles a due day (#446)

The link above first counted on the transaction's own date. That moved the series' schedule to the
day of a one-time payment, and put a payment made across a month's end in the wrong month: a
charge due on 1 June and paid on 31 May stayed due in June.

The link now stores the due day it settles, and silence, the projected date and the due rule read
that day. Spend and reversals still read the transaction's date.

- **Stored, not derived.** Which cycle a payment settles depends on the charges known when the
  user linked it. Derived on each read, a usual charge syncing in late would push the link one
  cycle on, and the next month's bill would read as paid.
- **Links made before this have no due day** and keep reading on their own date.
