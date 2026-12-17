/**
 * The one-off re-issued card pass over all history (#418). OWNER-only, run
 * once after applying migration 0012, and not while a sync is running: it
 * queues re-issued card pairs whose rows arrived before the detector existed,
 * or that a card-bill group already holds, for the Reconciliation inbox.
 *
 * Dry run by default (counts only, writes nothing); --apply queues. It never
 * confirms, re-categorizes or deletes anything, and a second run queues
 * nothing new. Output is the database name and counts: no row contents.
 *
 *   npx tsx scripts/reissued-card-history-pass.ts           # dry run
 *   npx tsx scripts/reissued-card-history-pass.ts --apply   # queue the pairs
 */
import "dotenv/config";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { drizzleReconciliationStore, reissuedCardHistoryPass } from "@/lib/reconciliation";

async function main() {
  const apply = process.argv.includes("--apply");
  const [{ name }] = await db.execute<{ name: string }>(sql`select current_database() as name`);
  console.log(`Database: ${name}`);

  const result = await reissuedCardHistoryPass(
    drizzleReconciliationStore,
    apply ? "apply" : "dry-run",
  );
  const held = `${result.heldByCardBills} of them held by a card-bill group`;
  if (apply) {
    console.log(`Queued ${result.queued} of ${result.found} pair(s) found (${held}).`);
  } else {
    console.log(`Dry run: ${result.found} pair(s) would be queued (${held}). Nothing was written.`);
    console.log("Run again with --apply to queue them for the Reconciliation inbox.");
  }
}

main()
  .then(() => process.exit(0))
  .catch(() => {
    // Never print the error: a database error carries the query and its row values.
    console.error(
      "History pass failed. Check DATABASE_URL and that migration 0012 is applied. " +
        "Pairs queued before the failure stay queued; a rerun queues only the rest.",
    );
    process.exit(1);
  });
