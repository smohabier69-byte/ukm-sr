# UKM website database

The website uses PostgreSQL 17 on the existing Contabo server. WhatsApp bot state,
Square stock, Moon's order store and Pink checkout remain separate. The application
has no runtime Neon fallback.

`CONTABO_DATABASE_URL` and `CONTABO_DATABASE_CA` are private Vercel configuration.
Use the production credential only for Production and the separate empty database
credential for Preview. The application verifies TLS against the supplied CA and
accepts only the intended database endpoint. Each function worker has at most two
connections. The database process has a 256 MB memory ceiling and a 35% CPU quota.

The existing account, password hash, customer linkage and order tables are retained.
`migration_dispatch_holds` suppresses automatic delivery of imported historical
pending orders; it does not mark them paid, delivered, rejected or confirmed.
Any release of these holds requires staff review, not blind replay.

`/api/health/database` returns only liveness and storage type. It exposes no
customers, connection information or raw errors. Order endpoints retain their
existing authentication and confirmation checks.

Contabo units: `ukm-website-db.service`, `ukm-website-db-backup.service` and
`ukm-website-db-backup.timer`. Hourly consistent dumps are retained for seven days
at `/var/backups/ukm-website-db`, under a separate local backup identity with
read-only database permissions. A successful dump is not alone a restore test;
restore a selected dump into an isolated scratch database and compare records.
Same-server backups do not provide automatic off-server disaster recovery.

The migration retains private source dumps for rollback and Moon historical
archival. Never commit credentials, customer exports or backup archives. Only
retire the old provider after source/target checks and the deployed website pass.

Local checks: `node --test scripts/test-contabo-config.mjs`,
`node scripts/test-contabo-journey.mjs` (Preview configuration only),
`node scripts/test-confirmation-api.mjs`, TypeScript and the production build.
The real database journey rolls its synthetic data back and sends no messages.
