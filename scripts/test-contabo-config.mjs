import { test } from 'node:test';
import assert from 'node:assert/strict';
import { databasePoolConfig } from '../lib/db/config.mjs';
const env={CONTABO_DATABASE_URL:'postgresql://ukm_app:synthetic-password@ukm-db.13.140.228.55.sslip.io:5433/ukm_store',CONTABO_DATABASE_CA:'-----BEGIN CERTIFICATE-----\nSYNTHETIC\n-----END CERTIFICATE-----'};
test('TLS verification remains mandatory and pool is bounded',()=>{
 const cfg=databasePoolConfig(env);assert.equal(cfg.ssl.rejectUnauthorized,true);assert.equal(cfg.max,2);assert.ok(cfg.connectionTimeoutMillis<=6000);
});
test('never falls back to old Neon credentials',()=>{
 assert.throws(()=>databasePoolConfig({DATABASE_URL:'postgresql://fake:fake@old.neon.tech/neondb'}));
});
test('unapproved servers, plaintext and SSL URL overrides are rejected',()=>{
 for(const value of ['postgresql://fake:fake@old.neon.tech:5433/ukm_store','http://ukm-db.13.140.228.55.sslip.io:5433/ukm_store',env.CONTABO_DATABASE_URL+'?sslmode=disable',env.CONTABO_DATABASE_URL.replace('/ukm_store','/postgres')])assert.throws(()=>databasePoolConfig({...env,CONTABO_DATABASE_URL:value}));
});
test('preview database is supported without using production',()=>{
 const url=env.CONTABO_DATABASE_URL.replace('ukm_app:','ukm_preview:').replace('/ukm_store','/ukm_preview');assert.equal(databasePoolConfig({...env,CONTABO_DATABASE_URL:url}).connectionString,url);
});
