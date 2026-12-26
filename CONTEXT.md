# Yitra — Domain Context

Glossary of terms, financial invariants, and architectural vocabulary that should be used consistently across PRDs, issues, ADRs, refactor proposals, test names, and UI copy.

This file starts lean. New terms get added by `/grill-with-docs` as planning sessions surface them — don't pre-define vocabulary that hasn't shown up in real work.

---

## What this project is

A private, self-hosted personal finance dashboard for a single user. Fetches and categorizes transactions from Israeli banks and credit cards (Bank Discount, Max and Cal verified; others experimental, per the `bank registry`). Local/Docker only for hosting and all bank data. Hebrew RTL interface.

Hard constraints: single-user, self-hosted, zero-leak logging. The only permitted external egress is redaction-gated AI categorization per [ADR-0008](./docs/adr/0008-redaction-gated-external-categorization.md) — anything else that sends data off the host is wrong by construction.

---

## Financial vocabulary

### `transaction`

A single financial event imported from a bank. Has a `description` (the raw merchant string from the bank, **never modified**) and an optional `custom_description` (user-edited override for display). When showing a transaction in the UI, prefer `custom_description` if set; otherwise show `description`. Rule matching always runs against `description`, never `custom_description`.

### `category type` — load-bearing

Every category has exactly one of five types. The type determines how the category contributes to financial totals:

| Type         | Counts toward         | Visible in totals? |
| ------------ | --------------------- | ------------------ |
| `income`     | Total Income          | Yes                |
| `expense`    | Total Expenses        | Yes                |
| `investment` | Investment deployment | Tracked separately |
| `transfer`   | Nothing               | Invisible          |
| `ignore`     | Nothing               | Invisible          |

`transfer` and `ignore` are **invisible to all financial calculations**. They exist to neutralize internal movements (Bit transfers, inter-account moves) and credit-card settlement charges so they don't double-count.

`investment` does **not** reduce Net Savings. Investing is the _deployment_ of savings, not their consumption. The dashboard shows it on a separate track.

### `Net Savings` and `Savings Rate`

```
Net Savings   = Total Income − Total Expenses
Savings Rate  = Net Savings / Total Income × 100
```

Investment, transfer, and ignore are excluded from both. If a calculation produces a different number, it's wrong.

A **comparable savings rate** is the Savings Rate only where it describes the month: there is none when Total Income is zero or negative (never a "0%"), and none beyond ±100% (spending more than twice what came in, or a net-refund month saving more than came in), where it measures the income base, not the month. The home screen shows "—" with the reason in words. `comparableSavingsRate` in `src/lib/analytics/month-metrics.ts` owns the rule (#320).

### `net outflow` — load-bearing

Total Expenses and investment deployment are **net**, never absolute: each row contributes `−chargedAmount`, so an outflow adds and an inflow (refund, returned check, reversal, money back from an investment account) **subtracts** from its own category type. A refund lowers Total Expenses and so raises Net Savings. Investment deployment is deposits minus withdrawals and is **negative** in a net-withdrawal month. `income` stays a plain signed sum. One exported helper owns the sign convention — `outflowContribution` in `src/lib/analytics` — and every expense/investment aggregation goes through it; budgets read category spend from analytics' `computeCategoryNetSpend` rather than restating either rule (#304). Absolute value stays correct only for amount _matching_ (recurring detection, transaction-matching, reconciliation), never for totals.

### `reversed posting` — load-bearing

An expense-typed debit the bank took back (a bounced cheque, a corrected charge): an expense-typed **credit** of exactly the same absolute amount, in the **same category**, is dated on the debit's day or up to **7 days** after it (`REVERSAL_WINDOW_DAYS`). Credits pair in date order and each cancels at most one debit: the nearest earlier one still unpaired of the credit's own `merchant identity` (the bank's description, never the custom one) when there is one in the window, otherwise (none of its merchant's in the window, or each already taken by an earlier credit) the nearest earlier one still unpaired, so a bank-worded reversal row still takes back its charge while another merchant's refund takes back its own purchase rather than a series' charge beside it (#412); equally near: the lower row id, since the reads carry no order. `net outflow` already nets the pair to zero, so totals need nothing more; the rule answers the other question, "did this charge happen?" — a reversed posting is **not an arrival** anywhere a row is read that way (the `month outlook`'s recurring arrivals, the biggest-expense insight), and never a `series charge`, so never `liveness evidence` either (#381). Because a credit can prefer its own merchant's debit from before the month, and which debit an earlier credit took decides what is left for it, a reader of one month pairs over the rows before the month it already reads, never a new read for them, and those rows only pair; no figure reads them. The `recurring due this month` rule takes a series' postings from recurring detection's own view over the recurring evidence, and judges their arrival, as the `month outlook` does (as of today, as of the data day, and for the projection's stand-in), on one month view over that same evidence, so the hero and the due list pair alike. The biggest-expense insight and the recap pair over that evidence too: its rows before the month, together with the month before they already read, so a month older than the evidence read still pairs with its month before. The arrival verdict leaves a flagged settlement lump dated by the month's end out of the pairing, and the biggest-expense insight and the recap leave out every one; recurring detection's own view pairs them, and the verdict on a past month pairs a lump dated after that month; each read lumps so before #412. The evidence read starts 18 months before the day it is read as of (`evidenceSince`; the readers read it as of `evidenceAsOf`): a chain of refunds reaching past that bound pairs as if it began there, and a month whose month before reaches past it pairs over rows recurring detection does not read. The lumps are the other way readers can still split: recurring detection's view pairs a flagged settlement lump that the month readers leave out, so a credit can take back the lump in one and another debit in the other, and a series' postings can then disagree with their arrival verdict about which debit that credit took back. The biggest-expense insight judges a month's postings together with the rows dated within the window after the month (`reversalMargin`), read apart from the month's rows: a debit late in a month reversed in the next month's first days is never that month's biggest expense, yet its expenses still book it (#377). The recap's most expensive day leaves out both a reversed posting and the credit that reversed it, whichever side of the month's boundary the other one falls on: the month is judged with the same margin after it (for last month's recap, this month's first days through today) and with the month before (the rows the recap already compares against). Those rows only mark reversals, and every recap total stays on the month's own rows, so a credit that reversed the month before's charge still lowers the month's expenses (#393). One pure owner: `reversedPostingIds` in `src/lib/analytics/reversed-posting.ts` (#362), with `reversalCredits` naming the credit that reversed each; it imports only `transaction-matching` (for `merchant identity`, itself dependency-free), so client-safe code may import that file directly.

### `spend floor` — load-bearing

Per-category, per-group and per-merchant figures — the spending breakdown, budget gauges, month-close verdicts, report breakdowns and top merchants — are the `net outflow` **floored at 0 at the leaf grain**: a category's (or merchant's) rows are netted first, then a key netting to ≤ 0 shows ₪0 and drops out of the breakdown (budget spend reads ₪0). Group roll-ups and budget subtrees sum the **floored leaves**, so one leaf's refund never offsets a sibling's spend. Month totals are **never** floored: they stay the true net. So in a month where some category nets to a refund, the breakdown's total exceeds Total Expenses by exactly that refund — the one place the two may differ, which is why a breakdown's own total is labelled a by-category sum (סך לפי קטגוריות), never "Total Expenses". Every net — leaf and month total alike — is rounded to agorot, so rows that cancel net to exactly 0 on both sides.

### `transfer` (vocabulary)

Say "transfer" — never "internal movement", "self-payment", or "between-account move". The category type is `transfer`; the GitHub issue, PR, refactor proposal, and UI copy all use the same word.

### `ignore` (vocabulary)

Say "ignore" — never "excluded", "skipped", or "hidden". The category type is `ignore`. A transaction marked ignore still exists in the DB; it's just invisible to financial totals.

### `installment`

A monthly charge that's part of a multi-payment purchase. Stored as **individual rows per monthly charge**, not collapsed. Each row has `installment_number` and `installment_total`. UI shows installment progress (e.g. "3/12") rendered from these fields.

### `pending lifecycle` — load-bearing

A charge is reported first as `pending` **with no `externalId`**, later as `completed` **with one**; banks may shift its date (up to 7 days), description or amount on posting. Its identity is therefore the **row**, never a bank id:

- **Takeover.** A completed transaction matching no `externalId` (and no exact composite) supersedes the account's open pending row — no id, date within ±7 days, closest date within the strongest match tier — **in place**, so the row keeps its category, `category_source`, `custom_description` and links. Tiers: same amount and description; same description; same amount _and_ same `merchant identity`. Within an account's scrape, still-pending transactions resolve first so their rows are claimed before a completed one can take over. Only pending rows are candidates; two completed same-amount charges stay two rows.
- **Sweep.** After an account's import succeeds, a `pending` row this scrape did not resolve to (matched, taken over or inserted) is deleted when it is **in-window and the scrape reported at least one pending transaction for that account** — the library silently drops a failed pending fetch on an otherwise successful scrape, so absence alone is not evidence otherwise. An orphan on an account with no live pending waits until a pending row appears. A row the scrape resolved to is never swept. Never after a bank error, OTP skip or a thrown import.
- **Twin healing.** An unseen `pending` row with an exact completed twin (same `chargedAmount` and `description`, completed date within ±7 days) is removed on any successful import, in or out of the window and regardless of what the scrape reported: the twin is stored proof the charge posted. Each twin retires one pending row. Pre-window pending rows without a twin are never touched.
- **Carry-over.** A removed pending row's trusted category (`user`/`rule`/`memory`), its `category_source` and its `custom_description` move onto its exact completed twin when the twin has none (the `overwrite law` applies: a trusted twin category is never overwritten; an `ai`-sourced one may be); the twin's open `pending_review` AI suggestions are superseded so accepting one later cannot overwrite the carried category.
- **Deleting a pending row** cascades its `ai_suggestions`, nulls its `category_corrections` and recurring `last_matched_txn_id` references, and releases the reconciliation group (the surviving members' group columns are cleared so detection can re-form it).

The lifecycle and deduplication are per account. The same completed charge on two accounts is never merged at import: a `re-issued card pair` goes to Reconciliation instead.

---

## Bank-domain vocabulary

### `settlement charge` / `"The Paradox"`

When a credit card settles on `יום החיוב`, the bank imports both the individual transactions (coffee, groceries, …) **and** the total monthly charge as a single deduction from the bank account. Without intervention, both get counted — doubling expense totals. Reconciliation (Phase 2) detects settlement-day lump charges by matching `sum(card cycle transactions) ≈ bank lump amount` and re-categorizes the lump as `transfer` so it disappears from totals.

Until it is re-typed, a lump reconciliation has flagged (`reconciliation_role = 'settlement_lump'`, queued or confirmed) is left out of **every per-category and per-merchant figure** — breakdowns, budget gauges, month-close verdicts, top merchants, insights — while month totals stay type-driven. A row is the lump only when it is typed `transfer` or flagged; never by description shape alone, since the P1 shape (`card_settlement` descriptor on a bank account) is safe only paired with matching card totals and on its own also matches direct debits, card-brand words and any 4-digit number.

Always say "settlement charge" or "The Paradox" — these names are used in BACKLOG.md, PRD-phase2.md, and the reconciliation module's identifiers.

### `suspected transfer`

A single **outgoing** row the AI step's transfer guard matched (its description has a transfer shape such as `העברה`) that is still unpaired after P1–P3. The guard keeps it from the provider and the sync step queues it in the reconciliation inbox as a singleton `transfer_pair` group at confidence 0.5. It is never auto-confirmed.

**A credit is never queued as a suspected transfer** (#303). `העברה מ…` is also how salaries and third-party payments arrive, and the descriptor carries no direction or counterparty, so a guarded credit gets neither the inbox nor the provider: it stays uncategorized and waits for a manual label, which writes user-tier `merchant memory` so later months resolve at import. An incoming leg of a genuine own-account transfer still pairs through P3. Singleton credits queued before this rule stay in the inbox, but bulk approve skips them; they are approved one by one.

Approving a suspected transfer records the user's decision: the row becomes `העברה פנימית` with `category_source = 'user'`. If the user already categorized it after it was queued (`user` or `memory` source), approving confirms the group and keeps that category. Approving never writes merchant memory, because an entry mapping a `העברה מ…` key to a transfer would swallow every later credit with that descriptor. Approving a two-leg pair also records its flips as `user`, but the two kinds differ:

- **P2 mirror** (same amount, same sign): flips only the bank side, whatever its source. A mirror is one charge seen from two accounts, so without the flip it would count twice.
- **P3 own-account transfer** (opposite signs): flips **both** legs to `העברה פנימית` whatever their source, exactly like the P2 bank side (#342). The #303 keep-the-category rule is for a singleton only, because it has no second leg to double-count against; a pair does, and keeping a leg's category would bring the half-flip back. Worst case: user-tier `memory` keyed on a `העברה מ…` descriptor (no counterparty) labels an own-account credit as income, and keeping it would leave that credit in Total Income. Only a group of two `transfer_pair` rows of opposite sign counts as P3; leftover `settlement_detail` rows never do. The inbox card says both legs leave the totals. Undoing the approved group releases the flips: both legs are cleared and re-categorized.

### `rejected pair`

A pair of transactions the user declined (דחה) in the reconciliation inbox — or **undid** after it was auto-applied or approved: undo is a rejection — persisted in `reconciliation_rejections` so no sync proposes it again. Rejection is **per pair**, never per row: each row stays free to pair with a different genuine counterpart. The pair is stored lowest id first; deleting either transaction (including the pending sweep) cascades its rejection away.

What rejecting a group records: a **settlement group** records the lump against each card detail (the same lump/detail set is never re-proposed, while the lump can still settle against other card rows); a **transfer pair** records its two members; a **suspected transfer** (singleton, no counterpart) records the row against itself, which only keeps the AI step's router from queueing it again — the row can still pair via P2/P3. Every detector (P1, P2, P3, and the re-issued card detector, see `re-issued card pair`) receives the rejected set from the store and skips those pairs. Rejecting or undoing resets each row to its rule result (or uncategorized), except a row carrying a `user` or `memory` category, which keeps it, and a `re-issued card pair` row, whose own rules are under that entry; the guard is in the write itself, so a category chosen after the read still wins. **Reject** (an unconfirmed group) has no exception: reconciliation wrote nothing, so even a user-chosen `העברה פנימית` stays. **Undo** (a confirmed group, approved or auto-applied) also releases the two categories reconciliation itself writes, `העברה פנימית` and the card settlement category, under any source: approval records the flip as `user`, and auto-apply overwrites the category but leaves a stale `user`/`memory` source behind. Known limit: approving a P2 pair overwrites a user category on the bank side by design, so undo cannot restore it.

P2 matches **exact amounts only**: a mirror is one charge seen from two accounts. P1 and P3 keep their tolerances.

### `re-issued card pair`

One installment listed on two card numbers (#418). A re-issued card is reported as a new account, and its installment plans continue on it, so a row the old card already listed (an installment listed ahead) arrives again on the new one. Deduplication is per account, so both rows are kept and the charge counts twice. The pair is **two completed rows on two different accounts of the same institution, with the same description, date, charged amount, installment number and installment total**. Two such rows on one account are two real charges and never pair; neither do rows on two institutions. A row that could pair with more than one other is ambiguous and never queued, as in P2/P3. "Same institution" is the same bank type, so two logins at one issuer can pair too; the owner's confirmation decides.

The pair is only ever queued (role `reissued_card_pair`); nothing is removed or re-typed until the owner decides, so **a proposal alone moves no figure**. Re-issued cards are not linked into one logical card.

- **Which rows it may take**: a free row, or one a card-bill (P1) group holds as a `settlement_detail`, queued or confirmed (owner decision, 2026-12-12): P1 claims every card row of a cycle, so a pair it reached first would otherwise never surface. Never a `settlement_lump`, a `transfer_pair` or a row of another pair. The detector runs before P1 on every sync, over the same 90-day read, so a pair whose rows land in one sync is queued before P1 claims them. The take is one write that clears the row's confirmation, and it writes nothing if either row has since joined another group.
- **The card-bill group that loses a detail** keeps everything else exactly as it was: its other members, its queued or confirmed state, its confidence (not re-scored), and its lump's category and `settlement_lump` flag. That holds even when only the lump is left (owner decision, 2026-12-12): a queued lone-lump group stays in the inbox, shown as a plain group, and is approved or rejected as it stands, as any card-bill group is.
- **Confirm**: the row that stays is the one on the account that goes on receiving the plan's later installments (a higher installment number of the same description, installment total and charged amount, on a later date; a later installment that differs by rounding is no evidence, and two plans alike in all three cannot be told apart). When that can't be told (neither account holds one, or both do), the **newer** account's row stays: the account whose earliest stored transaction is later, since `bank_accounts` records no creation time (equal: the higher account id). It is decided at approval, so an installment that arrived after queueing counts; an approval is refused when that answer differs from the row the inbox card named. Each pair is confirmed by itself, never by bulk approve: two cardholders, or a purchase split across two cards of one issuer, look the same. The other row becomes `העברה פנימית` with `category_source = 'user'`, whatever its source, exactly like a P2 mirror's bank side: being typed `transfer`, it leaves month totals, categories, top merchants, the 12-month chart and recurring evidence. It stays a confirmed group of one. In the same write the kept row leaves the group and the pair is recorded as a `rejected pair` (owner decision, 2026-12-12), so no sync proposes it again and the next sync's P1 can settle the kept row with its card's bill, as long as that bill's bank row is still free: a kept row taken from a card-bill group does not rejoin that group.
- **Refused approval**: confirming must never leave a total wrong (orchestrator's choice under the owner's delegation, 2026-12-12), so approval is refused, writing nothing and leaving the pair queued, when the kept row counts in no total (uncategorized, or a `transfer` or `ignore` category: flipping the duplicate would leave the charge counted nowhere), when there is no `העברה פנימית` category of type `transfer` to flip the duplicate to, or when the pair has lost a row. The owner categorizes the kept row and approves again, or rejects a pair he already fixed by hand.
- **Reject**: a `rejected pair` like any other. Both rows go free (no group), and they keep the categories they were imported with, as does the one row of a pair that lost the other: reconciliation wrote nothing to them, so the reset to the rule result other groups get is skipped (it could leave an `ai`-categorized row uncategorized, outside Total Expenses). A row a card-bill group held before is not returned to it: P1 only settles free lumps, so it rejoins no group that still has its lump. Rejecting a pair left with one row records only that row against itself, so a later sync can propose the full pair again.
- **Undo** from the transactions page is refused, writing nothing, for a row now in a pair still waiting in the inbox (a sync can take a confirmed card-bill detail after the page offered its undo): a waiting pair is answered in the inbox. Undo of a confirmed pair releases the flipped row, the only one left in its group, to its rule result: like a P2 bank side, its category before the flip is not kept, so with no matching rule it is left uncategorized. The pair stays recorded, so it is not proposed again.
- **History pass**: pairs whose rows arrived before the detector existed, or are older than the sync's 90 days, are queued by a one-off pass the owner runs after applying migration 0012 (`scripts/reissued-card-history-pass.ts`, dry run by default). It uses the same detector and queue write over all history, so it only queues, and a second run queues nothing new.

### `OTP` (one-time password)

Which institutions issue an OTP during scraping is a `bank registry` fact — each entry's `issuesOtp`, exposed by `bankIssuesOtp` — not prose to keep in sync here. No code branches on it to decide whether to prompt: the flow is **event-driven**. Every scrape is handed an `otpCodeRetriever`, and only an institution whose login actually challenges for a code calls it; that call is what raises `otp_required`. The OTP arrives as an SMS to the user; the UI prompts them to enter it within a 3-minute window (`/api/sync/otp` POST endpoint, promise-bridged to the scraper). On timeout the per-bank scrape fails and the next bank starts (per ADR-0003). Scheduled runs answer the same event with `skip()` and record `otp_skipped`.

### `sync claim` — load-bearing

The in-progress guard on `syncAllBanks` (issue #246): one claim, shared by every entry point that can launch a sync (the SSE route, the scheduler) and by the `categorization backfill`, refusing a second concurrent invocation instead of starting it — closing the OTP-bridge race above (two runs could otherwise both set the module-level OTP handler and race to resolve each other's code) and the double-Puppeteer-browser-per-bank hazard ADR-0003 doesn't itself prevent (ADR-0003 guarantees one browser per _bank_, not one _run_).

Deliberately **process-lifetime** (an in-memory claim in `src/lib/sync/claim.ts`), not a persisted DB row: this app is single-user/single-instance, so a crashed or killed process holds no claim and recovery on restart is automatic, with no staleness window to reconcile. Held on `globalThis`, not a bare module-level `const` — Next.js bundles the instrumentation hook (→ the scheduler) separately from the App Router route handlers, so a plain module-scoped claim would silently fork into two independent claims across bundles.

### `futureDebits` (scraper field, credit cards)

The `israeli-bank-scrapers-core` library exposes a `futureDebits` array on credit-card account objects, intended to surface upcoming charges. **It is empty in practice for Max and Cal.** Don't design features assuming `futureDebits` is populated — currently it isn't. The card-balance gap this caused is resolved by the `next-debit estimate` (below), which deliberately bypasses this field.

### `next-debit estimate` — load-bearing

What the dashboard shows as the "balance" of a card account (any account whose institution's registry `kind` is `card`; a `prepaid` stored-value account is not estimated and shows its reported balance): an estimate of the upcoming charge (החיוב הקרוב) against the bank account, **derived from stored transactions**, not read from the scraper. Decided in issue #102, shipped in PR #127.

The rule: sum of `chargedAmount` over the card's transactions with `processedDate` in `(today, today + 31 days]` — exclusive of today, inclusive at +31 days. Transaction status and type are deliberately ignored; the date predicate alone decides. Empty window → ₪0 (never "—"). The debit-date hint shown next to it is the in-window date carrying the largest absolute summed charge, so a small off-cycle straggler can't outrank the main billing-cycle date.

Invariants: it is **display-only** — it never enters Net Savings, expenses, or any financial total. `bank_accounts.balance` stays scraper-truth (null for cards); the estimate is computed live in `src/lib/analytics` (`computeNextDebitEstimate`). Installments need no special handling — each payment is its own row with its own `processedDate`, so the window naturally catches only the next payment.

---

## Categorization vocabulary

### `category` and `category rule`

A `category` is a Hebrew-named bucket with a `type` (see above). Categories form an optional one-level hierarchy: a category may be a `category group` or a `root leaf` (see below). `מזומן ומשיכות` (#133) is the honest home for purpose-unknowable money movement — ATM/cash withdrawals and generic P2P (bit/PayBox) — kept distinct from `העברה פנימית` (genuine own-account self-transfers). A `category rule` is a pattern that auto-assigns a category to matching transactions. Rules have a `priority` integer; higher priority wins. Rules are the top precedence layer — deliberately-authored law for pattern-shaped semantics (chain-wide matches, bank-mechanics strings). Per [ADR-0010](./docs/adr/0010-categorization-precedence-and-merchant-memory.md) they no longer grow by default: the "Create rule?" suggestion on manual assignment is removed; merchant memory is the default learning path.

### `category group` / `root leaf` — load-bearing

Categories form an **optional, exactly-one-level** hierarchy ([ADR-0011](./docs/adr/0011-hierarchical-categories-one-level-typed-leaf-only.md)). A `category group` is a category with children; a `root leaf` is a category with no parent and no children (all pre-hierarchy categories are root leaves). Every category has a `type`; a parent-child link requires **matching types** on both ends — there is no typeless or mixed-type group.

Say "group" and "leaf" — never "parent category" / "subcategory" as primary vocabulary.

### `leaf-only assignment` — load-bearing

A category with children is **not assignable** — derived from "has children", not a flag. Binds every assignment surface: the transaction picker, category rules, merchant memory, AI answers, and retroactive application. The AI's answer space is exactly the assignable (childless) categories; group structure is never rendered into the prompt. A group needing a catch-all gets an explicit general leaf, created deliberately — never auto-created.

### `aggregation lens` — load-bearing

The hierarchy invariant: grouping **never changes financial totals**. Net Savings, Total Expenses, and all type-driven calculations flow from leaves exactly as without hierarchy; a group's total is _defined_ as the sum of its leaves' totals, so a transaction contributes through exactly one leaf and double-counting is structurally impossible. (Leaves are taken after the `spend floor`, which is why a breakdown can exceed Total Expenses in a month with a net-refund category; grouping itself still adds nothing.) Breakdowns present group-first with drill-down; root leaves appear beside groups.

### `match type`

Rules match by one of four match types: `contains`, `starts_with`, `exact`, `regex`. The pure function `categorize(description, rules)` walks rules in priority order and returns the first match.

### `retroactive application` (Phase 2)

Applying a newly created rule to existing transactions, governed by the `overwrite law` (below): uncategorized and `ai`-sourced assignments may be overwritten; `user`/`rule`/`memory`-sourced never. (Phase 2 shipped fill-NULL-only; ADR-0010 extends it to `ai` rows.) Lives in `categories/retroactive.ts` as `previewRetroactiveApply` + `applyRetroactively`.

### `overwrite law` — load-bearing

The single rule governing every automated recategorization (retroactive rule application, memory fan-out, AI runs): automation may overwrite only `NULL` and `ai`-sourced assignments. `user`, `rule`, and `memory`-sourced assignments are never overwritten by automation. One sentence explains the system: user decisions are never overwritten; AI guesses yield to everything. Locked in [ADR-0010](./docs/adr/0010-categorization-precedence-and-merchant-memory.md).

### `category_source`

Provenance enum on transactions: `rule | memory | ai | user` (NULL = uncategorized). Records the **trust tier, not the mechanism** — a user-tier merchant-memory hit writes `memory`; an ai-tier hit writes `ai`, so a cached AI guess never gains protected status by passing through the cache.

### `corrections log`

Append-only record of every user recategorization of an already-categorized transaction: merchant key, pre-redacted description snapshot, from/to category **name snapshots** (immutable history that survives taxonomy changes), `from_source`, timestamp. First-time labeling is a memory write, not a correction. Consumers: AI prompts read `from_source = 'ai'` rows as anti-examples; taxonomy work (#133) reads the whole log as oscillation evidence.

---

## AI categorization vocabulary (Phase 3)

Locked in [ADR-0008](./docs/adr/0008-redaction-gated-external-categorization.md). Use these exact terms.

### `redaction boundary` — load-bearing

The line between what may and may never leave the host. Forbidden classes (credentials, secrets, national IDs, account numbers, any 5+ digit string) never cross; merchant descriptors cross only after redaction. Replaces the blanket "local-only, no third-party APIs" invariant from ADR-0005. The redaction rule set — digit runs of 5+, keyword-secret patterns, emails, credentialed URLs, home paths — is a pure, TDD'd module shared with the log sanitizer.

### `RedactedString`

Branded TypeScript type produced only by the redaction module. Provider adapters accept `RedactedString`, never plain `string`, so unredacted text structurally cannot reach a provider.

### `anchored confidence`

The 1–7 confidence rubric every provider must return, with each level behaviourally anchored (not a free-floating score). Drives tiered auto-apply. Same rubric for external and local providers.

### `tiered auto-apply`

Trust posture for AI suggestions: merchant-memory hits always apply (user-tier as trusted, ai-tier as a cached AI guess — see `merchant memory`); confidence 6–7 auto-applies marked-as-AI with one-click undo (overrides feed the corrections log); 3–5 queue as review suggestions; 1–2 stay uncategorized.

### `merchant memory` — load-bearing

Learned merchant-to-category mappings, consulted in bulk before any model call. Key = `extractMerchant(description)` (imported from `transaction-matching`, computed on raw `description`, never `custom_description`). Every assignment event writes an entry, in one of two trust tiers: **user-tier** (manual assignment, correction, explicit approval — hits always apply and outrank any model output) and **ai-tier** (written by confidence 6–7 auto-apply — hits skip the model call but the assignment stays marked AI-assigned with undo). Any user touch promotes the entry to user-tier. Conflicts are last-write-wins; a user-tier write fans out to existing same-key transactions under the `overwrite law`. Memory is managed through the transactions page (correcting any transaction of a merchant updates its entry) — it has no settings UI. Full model: [ADR-0010](./docs/adr/0010-categorization-precedence-and-merchant-memory.md).

### `zero-egress mode`

Running categorization against local Ollama behind the same adapter boundary — same anchored confidence, same review flow, no data leaves the host. Always selectable.

### `categorization backfill`

The explicit trigger (#263) that runs the sync's final AI step on its own over every still-uncategorized transaction, for a provider configured after the history was imported. Same step, same deps, so `tiered auto-apply`, the `overwrite law`, suppression and pacing are a post-sync run's; it holds the `sync claim` for its duration. Offered on the transactions page's uncategorized view only while a provider is configured. Not the one-time `category_source` backfill script of ADR-0010 §7.

---

## Budgets and goals vocabulary (Phase 3)

Locked in decision record #105 (budgets-goals-reports epic), goals accumulation amended by #183. Use these exact terms.

### `goals accumulate, budgets reset monthly` — load-bearing

The one law separating the two tracking primitives. A **goal** carries a running balance forward across months and measures progress toward a target — and since #183, all goals accumulate **one shared stream, distributed by priority** (see `goal ladder`): no shekel advances two goals. A **budget** (and the monthly savings target) evaluates one calendar month in isolation and resets — it never accumulates. When a feature is unsure which primitive it belongs to, this law decides.

### `savings goal` — load-bearing

A named cumulative target holding a rung on the `goal ladder`, with an optional **opening amount** (a head start counted toward this goal alone — it reduces the goal's claim on the pool), a start month, and an optional target month. **Progress = opening + the goal's slice of the `savings pool`, capped at the target** — a goal never shows past 100%; overflow belongs to the next rung. Negative months still show honestly: a shrinking pool retreats from the bottom rung up.

**A goal's target is above its opening amount** (#402): the form refuses a target at or below it, on a new goal and on an edit, in the goals schema at the action boundary (the Settings form runs the same schema, so it shows the refusal inline beside the target); a per-month entry is checked on the cumulative target it derives. The rule judges the amounts as stored, in agorot: both are rounded once and written as rounded, so a target a fraction of an agora above the opening is refused too. A goal stored with its target at or below its opening before that rule is **reached** from the start: the opening alone covers the target and no month can change that, so it shows "הושג" in place of any pace verdict (never behind, on pace, no deadline or withheld). The ladder decides it once, from the rung's need being zero, never from its fill: a goal the pool filled keeps its pace verdict. A reached goal claims nothing from the pool, can still be reordered and deleted, and an edit to it must pass the rule. No migration and no database constraint: the rule lives in the schema and the ladder.

> Supersedes (#183, 2026-07-19) the original #105 §5 semantics, where each goal independently accumulated the full Net Savings stream since its own start month — valid per-goal in isolation, but the same shekel advanced every goal at once. The start month survives as **pace anchor only**; it no longer bounds any accumulation window. Unclamped progress display is likewise superseded by waterfall fill.

A target month turns on **deadline pace**: a linear expected line, `expected = opening + (target − opening) × elapsed ∕ total`, anchored at the start month. **Pace compares like with like, at the end of the last ended month**: `elapsed` counts only the months that have ended, and the line is compared against the goal's ladder fill **as of that month's end** — the same fold over the `savings pool` through the month before the current one. The current month joins both on the 1st of the next month, because its saving may not have landed yet and its partial net dips before salary day; pro-rating by day was rejected because deposits are lumpy (a salary-day transfer) and would false-alarm before each one. So "behind" means short of what should have been saved by the end of last month, and a verdict judges only ended months (a saver who catches up mid-month reads behind until the next 1st). **Until the last ended month is `fully synced` the verdict is withheld** (#388), a value of its own, not "no deadline": that month's last days may be missing, and a month-end salary not in yet would read an on-rate saver behind. The goals card shows a muted line naming the month in place of the chip, and the verdict comes back once that month is fully synced; while one institution lags, home's figures for the new month come back before the verdict does. During the start month the line is the opening, so the verdict is on pace, synced or not (likewise before it). The displayed fill and progress still use the pool through today. The current month is that of the Israel calendar day (`israelCalendarDay`, as for the `home calendar day`), not the server clock, so a new month starts on the Israeli 1st. **`total` is inclusive** — the start month is month 1, so a Jan→Dec goal is 12 months and an on-rate saver reaches exactly 100% once the deadline month ends, with no overshoot. Per-month phrasing ("₪X לחודש עד תאריך") is form-entry **sugar** that derives the same cumulative target over that inclusive span; it is one goal kind in storage, not a separate shape. Manual contributions and linked-category progress were rejected.

> Supersedes (#382, 2026-12-04) the original pace line, where `elapsed` counted the current month from its 1st: the whole month's share was expected before its saving could land, so an on-rate saver read "behind" for the first half of every month. It also judged today's fill, which counts the current month's partial net; the verdict now judges the fill at the end of the last ended month against the line through that month, while the displayed fill keeps today's pool.

### `savings pool` — load-bearing

The single stream every goal draws from: cumulative **Net Savings** — the analytics definition, deployment-of-savings rule included (`investment` contributions remain pool money; liquid-vs-deployed is a presentation concern, never a pool redefinition) — since the **tracking-since month**: one global month, set explicitly by the user in Settings, never inferred. Editing it recomputes all goal progress (the ladder is judged against current values), and the UI must state that consequence.

### `goal ladder` — load-bearing

Active goals in user-set priority order, filled by a **stateless fold**: at any moment the current `savings pool` total is distributed top-down — each rung claims up to its need (target − opening), overflow spills to the next rung. There is no attribution ledger and no drain rule: a shrinking pool retreats bottom-first by construction, so the top priority is the most protected. A completed goal **holds its claim at 100% until archived**; archiving releases the claim — the gesture that pairs with actually spending the saved money. Archived goals leave the ladder but remain viewable history. Pool beyond all active needs is **unallocated surplus** (עודף ללא יעד) — shown, never hidden. A one-goal ladder behaves exactly as a single primary goal.

### `budget` — load-bearing

An optional monthly spending cap on a single **expense-type** category (one budget per category; enforced in `src/lib/budgets`, backstopped by the DB `uq_budget_category` index). A budget is a **gauge, not an allocation**: it evaluates one calendar month in isolation on `transactions.date` — the same window analytics uses — and resets (see `goals accumulate, budgets reset monthly`). Deleting a category cascade-deletes its budget (`ON DELETE CASCADE`).

**Budget spend = subtree spend**: the category's own expense spend plus its direct children's (each under the `spend floor`, and without a flagged `settlement charge` lump), over the one-level hierarchy — so it degenerates to self for a `root leaf`. A parent (group) budget and a child (leaf) budget may **coexist and evaluate independently**; there is no precedence or roll-up law between them.

### `budget pace` — load-bearing

Where a budget stands mid-month, from its spent fraction (`spent ∕ limit`) against the elapsed fraction of the month (inclusive day count: day 1 is `1∕daysInMonth`, the last day is exactly 1). One of four **pace verdicts**:

- `over` — spent ≥ 100% of the limit (outranks every other verdict, even early in the month);
- `at-risk` — spent fraction exceeds elapsed by more than the **warn margin** (+10 points);
- `comfortably-under` — spent fraction is below elapsed by more than the **reassure margin** (−20 points), but **never during the early-month mute window** (through day 7), so a sparse early month never over-reassures;
- `on-pace` — everything else, including exactly on either band edge.

The bands are deliberately **asymmetric** (warn eagerly, reassure reluctantly). The three tuning values (warn +10, reassure −20, mute through day 7) are named constants in `src/lib/budgets/pace.ts` — one edit point.

### `monthly targets` — load-bearing

Two optional overall (non-per-category) monthly numbers, stored as a single row (id=1, mirrors `scheduler_config`): the **monthly expense target** and the **monthly savings target**. The savings target is gauged against the month's Net Savings and, like every budget, **resets monthly** — but in V1 it is **evaluated at month close only** (`met`/`missed` once the month's last day has passed); intra-month savings pacing is deliberately deferred.

### `month-close verdict` — load-bearing

The דוחות monthly report's per-category-budget and savings-target results for a **CLOSED** month (issue #169, `src/lib/reports/month-close.ts`), composing the same `budget pace` core the Dashboard's live chips use — a past month naturally has `monthElapsed` fraction 1, so `at-risk` never occurs there and every budget resolves to `over` / `on-pace` / `comfortably-under`. Renders only once `isMonthClosed` is true; an in-progress month shows nothing here (the Dashboard's live pace chips already cover it).

**Judged against CURRENT values, not historical ones** — an acknowledged trend-reading simplification: neither a budget's `monthly_limit` nor the savings target is versioned, so re-opening a report for a month whose budget has since changed shows that month's actual spend against **today's** limit/target, not what was configured back then. The UI states this plainly next to the section.

### `month outlook`, `data day` and `usual month`

The **month outlook** answers "what's left this month, as of the last sync": remaining = monthly expense target − spent − recurring charges still due (a late `projected charge` still counts), never clamped — an overspent month reports its overage. What it reports as overspent is spent − target alone, what has already happened; charges still due aren't spent, so the hero names them beside it, and when only they take the month over the target it tells an overage **to come**, never one that happened (#442). It is one closed set of states (`src/lib/budgets/outlook.ts`, #312) that the home screen renders and never recomputes. Spent is `net outflow` through today, minus future-dated rows and a row reconciliation flagged as the `settlement charge` lump — recognised by that flag only, never by description shape, which outside P1's pairing also matches ordinary debits. Pending rows count as stored; the `pending lifecycle` is the importer's job. Which recurring charges are still due, on which day and whether late, is the `recurring due this month` rule, read as is. The projection's pace takes arrived charges out of spent; a series that arrived beside a reversed posting is taken out at no more than what its unreversed postings hold, so a reversal never zeroes the pace (a series with no reversed posting is taken out at its whole amount). The **data day** is the `home calendar day` of the last successful sync (the outlook's "as of"), capped at today; when that sync predates the month's first day the month has no data day yet. Days after the data day are **unknown, not zero-spend**: the projection stands on the data day: this month's pace is the spend through it (less the recurring charges that had arrived by then) spread over the data days only (still at least a week), the usual month's weight decays as data days accumulate rather than as the calendar advances, and the recurring charges it lands are those still due as of the data day. The actual series ends on the data day and the projection covers the rest, unsynced days up to today included. With no data day every row of the month is after it: the projection is the usual month's rate over the whole month plus the recurring charges still due, lowered by the month's credits and floored by its debits as below, and the hero states that nothing of the month has synced instead of a per-day figure — or, when some connected institution's latest successful sync already falls in the month (the outlook says whether one does; rows can't tell, since a bank lists installments ahead), that some accounts have not synced it yet. The no-target, thin-history and active states all carry the data day and whether any institution has synced the month. A current month with neither is **unsynced**: home shows no spent figure in a hero without a target, no remaining or spent figure in a hero with one unless the month is over target (the overage is the news either way, #391), no stat-tile figure and no budget pace for it, only the same line, because its ₪0 (or rows a bank listed ahead) would read as a result (#375); nor a category or top-merchant list, nor bars in its 12-month chart slot (#392), whose figures also take no part in the chart's scale, so a row listed ahead cannot shrink the other bars (#411); nor the insights that describe its spending (biggest expense, budget risk, category jump, #409), which `/api/insights` leaves out on the outlook's own reading (`monthDataReach` / `isUnsyncedReach` in `@/lib/calendar`, one derivation for the outlook, the home screen and the route) while the card debit, the attention counts, the upcoming recurring charges and the recap stay, and the row is absent when none is left; a partly synced month keeps all of its insights. A row can date after the data day (the data day follows the institution synced longest ago, so a fresher one reports later days; a bank can also list rows ahead): it is in spent, and it is never counted twice, in the path or in the pace. A **debit** after the data day is a day the projection's rate already stands for, so it only floors the path. A **credit** after the data day is money the rate never stood for coming back: the part of it that no earlier debit after the data day accounts for lowers the base the projection runs from (which purchase a refund returns is unknowable, so it is taken to return those after the data day first and the projection errs high). The pace still reads the spend through the data day, a purchase refunded later included. The exception is a recurring series the data day saw arrive whose every posting it saw has been reversed since (#362): as of the data day the model does not land it, so the base keeps, of the postings reversed after the data day, the one nearest the series amount (equally near: the earlier) as its stand-in, and that reversal does not lower the base; the charge is then due again or posted again, and counted once either way. The **floor** under the projected path is the spend known to stand by a day — what no later known row takes back, so a purchase refunded within the known rows never lifts the path — plus the recurring charges still due today (the outlook's own due charges, not the data day's: a charge that posted after the data day is in the rows already), each on its landing day. So the month never ends below spent + recurring still due, and with a hero over the target the forecast is over it too. A recurring charge that posted after the data day lands as due in the projection and is floored by its posting. After the data day the path never falls, so a projected crossing is the day it goes over the target and stays over: there is one exactly when the month ends over. A projected crossing is never put on the synced data day itself; one on an unsynced day up to today may already have happened, so it is never told as a coming date. Remaining, per day, recurring still due and staleness do not read the data day. A fresh sync makes the data day today, and nothing changes. The **usual month** is the mean expenses of up to three of the latest complete prior months with expense data — complete meaning every connected credential's data reaches back to the month's first day; with none, history is thin and the outlook shows no usual month, suggested target or projection. A suggested target derived from it is only ever suggested, never written.

A month is **fully synced** once the oldest of the connected institutions' latest successful syncs (the outlook's "as of") falls, on the `home calendar day`, after the month's last day; never with no successful sync. A connected institution that has never succeeded does not hold it back. Until then the month's last days, or rows posting late, may be missing: a closed month's outlook says it **may be incomplete** (#380), and the hero says so under its verdict, naming the month's last days, or the whole month when the oldest sync predates the month itself; a `savings goal`'s pace verdict is withheld until the last ended month is fully synced (#388). One predicate decides it, `monthFullySynced` in `src/lib/calendar`, over one read of the oldest sync, `readSuccessfulSyncs` in `src/lib/budgets`; nothing restates either.

### `month-to-date comparison` — load-bearing

The home screen's month-over-month figures — the stat tiles' changes, the category list's changes and the category-jump insight — compare a running month with the month before over the **same days**, and those days end at the month's `data day` (#415): one window, `monthToDateWindow` in `src/lib/analytics/month-to-date.ts`, which the insights and the home trends share. Days after the data day are unknown, not zero-spend, so they are compared on neither side. A row dated after the data day (a fresher institution's, or one a bank lists ahead) is **in the month's figures but in no comparison**, as it is in the `month outlook`'s spent but not its pace: the tile and category amounts, the 12-month chart's running-month point and the biggest-expense insight count the month's rows through today, while every change, percent and "previous" figure stands on days 1 through the data day of both months. Comparing that row with the month before's same days instead would set one institution's later days against the other institutions' days that this month hasn't read. When the comparison stops before today the caption names the days, "מול 1–4 בנובמבר" (the month before's days, within its length); synced today it stays "מול אותם ימים בנובמבר", and every figure is as before. The quiet-categories list ("had spending last month, not yet this month") counts its threshold (`QUIET_CATEGORIES_VISIBLE_FROM_DAY`) in data days. Everything above is for a running month that has a data day. A running month with **no data day** (its every row is after the data day, in the `month outlook`'s terms) is the exception: its comparison still runs through today on both sides, its rows included, as it did before #415, and its quiet-categories threshold counts calendar days. When nothing of it has synced, the stat tiles, the category list and the quiet list show nothing for it (#375, #392); the category-jump insight has no such gate, so a row a bank lists ahead, dated on or before today, can still make a through-today jump there. When it is **partly synced** — the oldest institution's last successful sync predates the month's first day while another's falls in it — home shows its figures and that through-today comparison, which can still read the unsynced days as a drop; this is the behaviour from before #415, left as it was. For every running month, when the comparison shows counts calendar days (`MONTH_OVER_MONTH_VISIBLE_FROM_DAY`), and history coverage is checked through the last day compared. A closed month is compared whole with the whole month before, whatever the sync.

### `recurring due this month` — load-bearing

Whether a live `recurring series` is due in a month is a calendar fact with one owner, `recurringDueThisMonth` in `src/lib/budgets/recurring-due.ts` (#353). A series is **due this month** when it has not arrived in the month and its **calendar due date** (its last charge plus the cadence in calendar months — 1, 3 or 12 — the day clamped to the month's length) is on or before the month's last day. A last charge on its month's last day may itself be a clamped day, so its calendar due date is the target month's last day (Jan 31 → Feb 28 → Mar 31, but a leap year's Feb 28 → Mar 28; #383 amends #353); only the last charge is read, never an anchor day from earlier ones. A charge the bank already lists for a later day this month is due on that day. It is **late** when that date is before today, on the `home calendar day`, and the data covers it: the date is also before the Israel calendar day of the oldest of the connected institutions' latest successful syncs (the outlook's "as of", the one read `getOldestSuccessfulSync`). Days after that sync are unknown, not empty, so a charge due in them is only due — same group, subtotal and date — and with no successful sync nothing is late (2026-12-11: #400 amends #353). A charge has **arrived** only through a row that counts as spend and is a `series charge` (so a small same-merchant row beside a reversed charge is no arrival, #381); one that posted uncategorized is still due, awaiting a category, and never late. A `reversed posting` is not an arrival: while the series is live, a series whose only postings this month were reversed, in band of the series' reference, is still due on that posting's day, and late once it has passed and the data covers it (above), until another posting arrives; a reversed posting out of band is not among the series' postings, so the series is due on its calendar due date. At the `death threshold` it goes dormant and leaves the rule, as a charge that never posted does (#381). "Today" is the home calendar day; `silence` runs to the data, so a series leaves the rule only for silence in synced days (#401). The due verdict and liveness stop at the month's end, so rows the bank lists for later months don't hide this month's charge. Two reads go past it: reversals, so a credit after the month's end still reverses its posting in every view the rule holds; and the "בהמשך" date, which reads a charge the bank lists after the month's end (#416). Expected amounts are rounded to the agora once, and every surface shows the rule's own subtotal. Four surfaces read the rule and none restates it: the `month outlook`'s recurring still due (the hero's קבועים), the "קבועים שעוד יחויבו החודש" insight, the home upcoming section's **"עוד החודש"** group — same charges, count and subtotal — and home's attention count of late charges (`/api/attention-counts` `lateRecurring`, always the current Israel month's, #374). The section's other group, **"בהמשך"**, holds every other live series whose next charge is within the 31-day horizon, dated by its `projected charge` — except that a projection landing inside the month (which day-interval drift does at month ends) takes the calendar due date instead, so an arrived series' next cycle is never listed again in the month it was paid; a charge the bank already lists after the month's end dates it on that day (#416), and a series is never in both groups, so a charge listed ahead within the month is in "עוד החודש" only. No total spans both groups.
_Avoid_: upcoming total (names neither group; the old single total mixed this month with next)

### `home calendar day`

"Today" for the home screen's aggregates — the month outlook, the insights, the upcoming charges and the goal ladder's pace month — is the calendar day in **Israel** (`israelCalendarDay`, `src/lib/calendar`), not the UTC day: for the first two or three hours of each local day the UTC date is still yesterday, which on the 1st would show the new month as not yet started. Budget pace's own default is still the UTC day; a home aggregate that reads it passes the Israel day explicitly. The subscriptions page and the missed-payment and dormant detectors (on that page and in home's anomaly count) take the same day, given to their day arithmetic as `israelDayAtUtcMidnight` (#376), for reversals and "next charge in N days"; their `silence` runs to the oldest sync's Israel day instead (#401). The sync day is its own type (`SyncDay` in `src/lib/calendar`, an object holding the Israel day), so a `Date` or a bare day string can't be passed where the sync day goes, nor the sync day where today goes; turning one into the other has to be written out.

---

## Recurring-charges vocabulary (Phase 3)

### `recurring series`

A detected repeating charge (subscription, standing order, membership) persisted in `recurring_expenses`, keyed by a fingerprint of (`merchant identity`, cadence) — amount is deliberately excluded, so a price change cannot fork or freeze a series. `cadence` is its repeat interval: monthly, quarterly, or annual.
_Avoid_: subscription (a series need not be a subscription — standing orders and fees qualify)

### `liveness evidence` — load-bearing

The only admissible input for judging whether a series is live: the series' most recent `series charge`, judged with postings reversed as of today (a credit already in the data has reversed its debit, whatever day the data reaches), and its `silence` measured up to the data. The stored `next_expected_date` is **never** lifecycle input — it is a detection-time display artifact. See [ADR-0012](./docs/adr/0012-evidence-based-derived-recurring-lifecycle.md).

### `series charge` — load-bearing

A posting is a series' charge when it is a money-out row of the same `merchant identity` as the series' `merchant`, not a `reversed posting` as of today, and within a factor of **2.5** either way, bounds included (0.4× to 2.5×, `SERIES_AMOUNT_BAND`, compared in agorot), of its **reference**: the median of the series' previous up to 3 same-merchant postings unreversed as of today, out-of-band ones included. Same-day postings are read in id order. The first posting has no reference and is accepted. One pure owner, `seriesCharges` in `src/lib/recurring-detection/project.ts` (#381), read by `liveness evidence`, the **observed amount** (the mean of the last 3 series charges not `paid another way`, the stored `expectedAmount` when the evidence window holds none: the expected charge in the forecast and on the home surfaces; the subscriptions page still shows the stored `expectedAmount`, in its rows and their alerts, and the price-change alert compares against it), the price-change, missed-payment and dormant alerts, and the `recurring due this month` rule's arrivals; none matches postings on its own. The due rule's postings for a month are its series charges there plus the month's postings reversed as of today that are in band of the same reference at their place; the `month outlook` judges those reversals as of today for remaining and as of the data day for its projection, where a posting reversed after the data day was an arrival. A reversal is seen across a month's boundary: a debit on the 28th reversed on the 2nd of the next month is no charge, so it doesn't reset the series' silence. Accepted consequences ([#381 decision](https://github.com/ShayIsso/yitra/issues/381#issuecomment-7631839481) and its [correction](https://github.com/ShayIsso/yitra/issues/381#issuecomment-7632663764)): a same-merchant stray **within** the band still counts (no band can tell a one-off at a similar price from the real charge); a price change beyond 2.5× reads as not arrived for the first two postings at the new price, then the reference catches up (a monthly series can read dormant in between); a reversed charge has the lifecycle of a charge that never arrived — due, late, a missed payment, dormant at the `death threshold`, then off the due rule and the forecast; once the series is dormant, the reversed debit and its credit are ordinary rows in the `month outlook`'s stale-data-day projection (the rule for a purchase refunded after the data day: liveness as of the latest data wins over the data-day view; since #401 the lifecycle's silence runs to the sync day like any other); with two amounts at one merchant more than 2.5× apart, until #242 changes the fingerprint grain, the reference follows whichever is more frequent among the last three postings — when they strictly alternate neither is followed and the series reads dormant, and a stray more frequent than the charge is followed, so a small same-merchant row is kept from counting as the arrival only while such rows are rarer than the charge; either way the stored amount can raise a price-change alert; a bank-worded reversal row (one naming no merchant with an equal debit in its window), or a refund whose own merchant's debits in the window are all taken by earlier credits, still pairs with the nearest equal debit, so it can mark a series' charge reversed when it in fact took back another merchant's purchase, and that charge then also stops counting as liveness evidence (#412 prefers the credit's own merchant whenever one is still unpaired in the window); and with exactly two previous postings the reference is their midpoint, so a young series can lose a real month.

A transaction the user marked `paid another way` is a series charge of the series it names, whatever its merchant and amount, and never another series' charge.

### `paid another way` — load-bearing

The user's word that one transaction paid a `recurring series`' charge by another method than its usual one ("שולם בדרך אחרת": a bank transfer instead of a standing order, #444). Stored as a link from the transaction to the series (`recurring_payments`): a transaction pays at most one series, the link goes with either side and with the series' cancellation, and a pending row's link moves to the completed row it posted as (`pending lifecycle`). The linked transaction is a `series charge`, so the `recurring due this month` rule, the forecast, `silence` and every alert read it as the arrival of the charge it **settles**, on that charge's due day, and the next charge is expected a cadence after that day (#446). The day is stored when the link is made (`settles_on`, `settledDueDate`): the latest due day the payment wasn't made before, else the first missing one, paid ahead; a bounced charge is missing on its own day. It isn't derived later, because a charge that arrives afterwards would move the link to another cycle and hide a bill nobody paid. A link stored without one, made before #446, reads on its own date. So a charge due on 1 June and paid on 31 May has arrived in June, and one due on 28 May and paid on 2 June is no arrival of June's. The money keeps its own date: spent, a `reversed posting`'s window and "חויב לאחרונה" read the day it moved, and the pace takes the payment out in the month it was paid, whichever month's charge it settled.

It is judged like any other charge otherwise: a `reversed posting` pays nothing, one with no category yet leaves the charge awaiting a category, and a row retyped to transfer, ignore or investment is no evidence, so it stops counting until it is retyped back.

It is **one-time**: it settles that charge and teaches nothing. It never enters the observed amount, raises no price change, and is left out of detection (repeated links never become a second series for the same bill). Another merchant's row stays out of the reference too; the series' own, linked because its price jumped out of band, moves it as any posting does. The month outlook's pace takes out what it really held, not the expected amount. An active series offers it from the day its last charge is about a cadence old, or a later month's charge bounced (`paymentOffer`, which the server action enforces too): the expense and uncategorized transactions since that charge that no series has as its charge, one of the same category and amount marked as likely. Only the user links one, and they can undo it for two cadences after its date, and for as long as no charge has followed it.

### `merchant identity` — load-bearing

The single answer to "are these two descriptors the same merchant?", owned by `transaction-matching` (`sameMerchant`, over the `merchantKey` identity key). One definition, two consumers that must never disagree: detection's merchant clustering and `liveness evidence` matching. Identity survives **descriptor drift** — a per-charge machine token, a per-charge date stamp, a branch rename — because a series whose charges continue under a drifted descriptor would otherwise be clustered as one merchant yet derived dead from evidence (#237). Distinct from `extractMerchant`, which stays a _persisted_ key (`merchant memory`, `recurring_expenses.merchant`) and so may not be redefined; identity layers on top of it and is idempotent, which is what lets a stored merchant re-key without a migration.
_Avoid_: fuzzy match (identity is a verdict, not a score; whole-string similarity alone reads sibling names as one merchant)

### `live` / `dead` — load-bearing

A series is **live** when its silence is under the death threshold, **dead** otherwise. The verdict is derived at read time and never persisted — `status: active` means "not user-retired", not "alive". Explicit user cancel is the only persisted death. Dead-but-uncancelled series surface as dormant alerts for owner adjudication.
_Avoid_: retired, expired (as automated states)

### `silence` and the `death threshold`

**Silence** is the days from a series' last `series charge` to the day the data reaches: the Israel calendar day of the oldest of the connected institutions' latest successful syncs (the one read `getOldestSuccessfulSyncDay`, the `month outlook`'s "as of"), never past today. Days after that sync nobody has read, so they are unknown, not silent: a gap between syncs can't make a series a missed payment or dormant, and so can't drop it from the due rule, the upcoming section or the forecast; with no successful sync at all nothing is either (#401). The evidence those reads judge on is the 18 months before the same day (`evidenceAsOf` in `src/lib/recurring-detection`), so a series' last charge can't age out of it in unsynced days either. A synced-today install judges exactly as before. The missed-payment alert needs the data to cover the cadence plus 7 grace days. The **death threshold** is 1.5× the cadence interval (monthly ≈ 45d, quarterly ≈ 137d, annual ≈ 548d) — one shared constant with the dormant/missed anomaly detectors, so a series can never be simultaneously "dormant" on one page and "upcoming" on another. A price change within the series-charge band must not kill a series; a reversed posting or an out-of-band stray never resets silence.

### `price regime` and `incidental charge`

Within one merchant's charges, a **price regime** is an amount bucket the merchant charged at least three times — a plan or price the merchant genuinely billed, whether or not those dates turn out to form a cadence. Everything else at that merchant is an **incidental charge**. Detection's exclusivity heuristic weighs a candidate series against the merchant's incidental charges only, never against its other regimes: measuring against _all_ of the merchant's activity made a series that changed price mid-window a structural minority of itself, so a live standing order whose branch descriptor and price both moved was never detected (#237). Regimes are sequential (a price rise retires the old one) or concurrent (two plans at one merchant).

### `projected charge` — load-bearing

A forward forecast entry for a live series: projected date = last `series charge` + cadence interval; expected amount = the series' observed amount. A series charge dated after today is one the bank already lists ahead: it is the **next** charge, never the last, so the projected date is the earliest such charge's day, and the subscriptions page's "חויב לאחרונה" names the latest charge dated on or before today (none when every one is listed ahead); a charge dated today has happened (#416). It still keeps the series live, as any charge in the data does: `silence` and the missed-payment and dormant verdicts read it as before. Both computed from liveness evidence, never read from stored columns. A projected date in the past (series overdue but not yet dead) is still shown, first — "expected any day". The upcoming-charges forecast horizon is 31 days, so every live monthly series appears exactly once (one whose next charge the bank lists further out than that, not at all). The day interval drifts across month ends (a charge on Jan 31 projects to Mar 2, one on the 1st of a 31-day month onto the 31st), so it never decides whether a charge belongs to the current month: on the home screen that is the `recurring due this month` rule's calendar due date, and a projection dates only a charge beyond the month (the upcoming section's "בהמשך"). The subscriptions page still shows the projection as is, and only says when it was expected ("היה צפוי ב-…"): "late" (איחור, מאחר) is the due rule's calendar verdict alone, since near a month end the two disagree about the same series. A projection on or after the sync day and before today is unknown, not missed: its row says "לא סונכרן מאז …" and raises no alert (#401).
_Avoid_: fabricated charge (a projection for a dead series — the #192 defect; must never render)

---

## Openness vocabulary (Phase 3)

Locked in [ADR-0013](./docs/adr/0013-declarative-bank-registry.md) and [ADR-0014](./docs/adr/0014-first-run-bootstrap-and-secret-placement.md) (#110). Use these exact terms.

### `bank registry` — load-bearing

The single committed, frozen, DB-free source of every fact about a supported institution: id, Hebrew and English display names, `kind` (`bank`, `card`, or `prepaid` for a stored-value instrument that never settles through a bank payment), `issuesOtp`, scraper company id, credential fields, and tier. Two laws bind it: **a bank literal outside the registry is a bug**, and **code branches on a registry property, never on a bank id**. The second is the load-bearing one — label drift is cosmetic, behaviour drift (a new institution missing from a `CARD_BANK_TYPES` set) is wrong money. Not a table, not a plugin format: an entry cannot make an institution work — only the scraper library can — so runtime-addable entries would only enable broken rows.
_Avoid_: bank list, bank map (both name a copy; there is exactly one)

### `verified tier` / `experimental tier` — load-bearing

Two presentational trust levels on a registry entry — **never a second code path**. `verified` means we have tested the institution with real credentials; `experimental` means the library implements it and we have not. An experimental failure must read as "unverified institution", never as an app defect. The registry's tier is the global default and changes by pull request; an installation overrules the label from its own evidence, so **a recorded successful sync retires the caveat on that install**. The distinction: _the registry states what we have verified; the instance states what it has observed._

### `credential field kind` — load-bearing

One of a **closed** union (`text`, `password`, `national-id`, `account-number`, `card-6-digits`) naming how a credential field renders and validates. A generic form builds any institution's credential form from its field list; per-bank form forks and duplicated Zod schemas do not exist. Field descriptors are curated by us and **pinned by assertion against the scraper library's `loginFields`**, since pure derivation breaks on non-user-entered fields and yields no Hebrew labels or secrecy marking. `password` is the only kind marked secret — national IDs and account numbers are already covered structurally by the `redaction boundary`'s 5+-digit rule.
_Avoid_: field schema (implies a DSL; the kinds are closed and each maps to one rendering)

### `onboarding completion` — load-bearing

The explicit `onboarding_completed_at` flag on the single-row settings table — the **sole** first-run signal, never inferred from data (deleting your only bank must not relaunch onboarding). Only the app-password step is mandatory; every later step is skippable and lands the user in the app with the corresponding empty state. Onboarding is a courtesy path, never a gate, and has no re-run entry point — each step's real home is in Settings.

---

## Architectural vocabulary

### `deep module`

A module with a small public interface hiding a large implementation (Ousterhout). The architectural baseline for every domain module in `src/lib/`. See [ADR-0007](./docs/adr/0007-deep-modules-with-store-pattern.md) for the formal decision.

### `pure functional core` / `DB-backed wrapper`

Every domain module splits computation (pure functions taking data, returning data, never touching the DB) from persistence (thin wrappers that fetch, call the pure function, persist the result). `src/lib/analytics` is the reference implementation.

### `Store pattern`

A TypeScript interface (e.g. `TransactionStore`) representing the persistence boundary. The Drizzle implementation is one of potentially many; tests inject in-memory implementations. **Tests must not mock Drizzle calls directly.** Reference: `src/lib/transactions/import.ts`.

### `Zod boundary`

Every API route and Server Action validates input through a Zod schema co-located with the module that owns the type. Hebrew error messages. No untyped JSON crosses into module code.

---

## Triage and workflow vocabulary

`AFK`, `HITL`, `needs-triage`, `needs-info`, `wontfix` — see [`docs/agents/triage-labels.md`](./docs/agents/triage-labels.md). Do not create parallel `ready-for-agent` / `ready-for-human` labels; reuse `AFK` / `HITL` as-is.

---

## What's deliberately not here

- **Reconciliation patterns (P1/P2/P3, confidence scores)** — Phase 2 work in progress. `/grill-with-docs` will capture these terms during reconciliation planning, not before.
- **Module file layouts and test surfaces** — read the code: `src/lib/*/index.ts` is each module's public interface. [`ARCHITECTURE.md`](./ARCHITECTURE.md) is the frozen Phase 2 blueprint (historical record, not living truth).
- **Architectural decisions and their rationale** — see [`docs/adr/`](./docs/adr/). Cross-check before contradicting.
- **Deferred features** — see [`BACKLOG.md`](./BACKLOG.md).
- **Personal preferences and workflow gotchas** — these live in Claude's memory (`MEMORY.md` outside the repo), not here. CONTEXT.md is for _the codebase_, not _the developer_.
