import { NextResponse } from "next/server";
import { getAccountBalances } from "@/lib/analytics";
import { getOldestSuccessfulSyncDay } from "@/lib/budgets";

export async function GET() {
  const data = await getAccountBalances(await getOldestSuccessfulSyncDay());
  return NextResponse.json(data);
}
