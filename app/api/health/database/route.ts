import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/** Liveness only: never return accounts, orders, database addresses or errors. */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    const result = await db.execute(sql`select ssl from pg_stat_ssl where pid = pg_backend_pid()`);
    if (result.rows[0]?.ssl !== true) throw new Error("TLS verification required");
    return NextResponse.json({ available: true, storage: "contabo" }, { headers });
  } catch {
    return NextResponse.json({ available: false }, { status: 503, headers });
  }
}
