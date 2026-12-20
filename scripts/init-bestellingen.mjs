import { Pool } from "pg";
import { databasePoolConfig } from "../lib/db/config.mjs";

// Add only the order-notification table defined in lib/db/schema.ts.
// Existing accounts, products, payments and stock are not modified.
if (process.env.BESTELLING_BOT_SLEUTEL) {
  const pool = new Pool(databasePoolConfig());
  try { await pool.query(`CREATE TABLE IF NOT EXISTS "bestelling" (
    "bestelnummer" text PRIMARY KEY,
    "bericht" text NOT NULL,
    "gegevens" jsonb NOT NULL,
    "aangemaaktOp" timestamp DEFAULT now() NOT NULL,
    "afgeleverdOp" timestamp
  )`); } finally { await pool.end(); }
  console.log("Websitebestellingen: tabel gereed.");
}
