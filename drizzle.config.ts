import process from "node:process";
import { defineConfig } from "drizzle-kit";

try {
  process.loadEnvFile(".env.local");
} catch {
  // .env.local ontbreekt (bijv. in CI, waar de variabelen al in de omgeving staan).
}

export default defineConfig({
  schema: "./lib/db/schema.ts",
  out: "./lib/db/migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.CONTABO_DATABASE_URL!,
    ssl: { ca: process.env.CONTABO_DATABASE_CA?.replace(/\\n/g, "\n"), rejectUnauthorized: true },
  },
});
