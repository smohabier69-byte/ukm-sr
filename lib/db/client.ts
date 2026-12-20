import "server-only";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { databasePoolConfig } from "./config.mjs";

import * as schema from "./schema";

// Small bounded pool per serverless worker. Production and previews use separate databases.
const pool = new Pool(databasePoolConfig());
export const db = drizzle(pool, { schema });
