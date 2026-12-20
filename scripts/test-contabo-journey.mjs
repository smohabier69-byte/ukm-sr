import { build } from 'esbuild';
import nextEnv from '@next/env';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
nextEnv.loadEnvConfig(process.cwd());
const source=`
import assert from 'node:assert/strict';
import { db } from '@/lib/db/client';
import { users, addresses, wishlistItems, bestellingen } from '@/lib/db/schema';
import { eq, sql, and, isNull } from 'drizzle-orm';
let checks=0;
try {
 await db.transaction(async tx=>{
  const id='MIGRATION-TEST-ROLLBACK';
  const [u]=await tx.insert(users).values({id,name:'TEST',email:'migration-probe@example.invalid',passwordHash:'synthetic-not-a-real-password'}).returning();
  assert.equal(u.id,id);checks++;assert.ok(u.createdAt instanceof Date);checks++;
  const [address]=await tx.insert(addresses).values({userId:id,label:'TEST',naam:'TEST',straat:'TEST',plaats:'TEST'}).returning();
  assert.equal(address.userId,id);checks++;assert.equal(address.isStandaard,false);checks++;
  await tx.insert(wishlistItems).values({userId:id,squareCatalogObjectId:'SYNTHETIC-TEST'});
  assert.equal((await tx.select().from(wishlistItems).where(eq(wishlistItems.userId,id))).length,1);checks++;
  await tx.insert(bestellingen).values([{bestelnummer:'UKM-MIGRATION-HELD',bericht:'TEST NIET VERSTUREN',gegevens:{test:true}},{bestelnummer:'UKM-MIGRATION-NEW',bericht:'TEST NIET VERSTUREN',gegevens:{test:true}}]);
  await tx.execute(sql\`insert into migration_dispatch_holds(reference,reason) values ('UKM-MIGRATION-HELD','TEST')\`);
  const feed=await tx.select().from(bestellingen).where(and(isNull(bestellingen.afgeleverdOp),sql\`NOT EXISTS(SELECT 1 FROM migration_dispatch_holds h WHERE h.reference=\${bestellingen.bestelnummer})\`));
  assert.ok(!feed.some(r=>r.bestelnummer==='UKM-MIGRATION-HELD'));checks++;
  assert.ok(feed.some(r=>r.bestelnummer==='UKM-MIGRATION-NEW'));checks++;
  tx.rollback();
 });
 throw new Error('Transaction was not rolled back');
} catch(e) { if(e.constructor.name!=='TransactionRollbackError')throw e; }
assert.equal((await db.select().from(users).where(eq(users.id,'MIGRATION-TEST-ROLLBACK'))).length,0);checks++;
assert.equal((await db.select().from(bestellingen)).length,0);checks++;
console.log(JSON.stringify({real_database_checks:checks,database:'isolated preview',test_data_rolled_back:true,real_orders_sent:0,emails_sent:0}));
`;
await build({stdin:{contents:source,loader:'ts',resolveDir:process.cwd()},outfile:'.contabo-journey-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'server-only-test',setup(b){b.onResolve({filter:/^server-only$/},()=>({path:'server-only',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'',loader:'js'}));}}]});
await import(pathToFileURL(resolve('.contabo-journey-test.mjs')).href);
