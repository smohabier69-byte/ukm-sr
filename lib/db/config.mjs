/** Contabo only. Credentials stay on the server; TLS verifies our private CA. */
export function databasePoolConfig(env = process.env) {
  const value = env.CONTABO_DATABASE_URL;
  const ca = env.CONTABO_DATABASE_CA?.replace(/\\n/g, "\n");
  if (!value || !ca?.includes("-----BEGIN CERTIFICATE-----")) throw new Error("Contabo database configuration is missing");
  const url = new URL(value);
  if (url.protocol !== "postgresql:" || url.hostname !== "ukm-db.13.140.228.55.sslip.io" || url.port !== "5433" || url.search || url.hash ||
      !["/ukm_store", "/ukm_preview"].includes(url.pathname) || !url.username || !url.password) throw new Error("Invalid Contabo database endpoint");
  return { connectionString: value, ssl: { ca, rejectUnauthorized: true }, max: 2, idleTimeoutMillis: 10000, connectionTimeoutMillis: 6000, allowExitOnIdle: true };
}
