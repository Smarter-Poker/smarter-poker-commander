import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function qualifyMembershipSettlement(sql, { member, other, actor }) {
  const plan = randomUUID(), foreignPlan = randomUUID(), freePlan = randomUUID(), custom = randomUUID();
  await sql(`alter table commander_members add column membership_tier text, add column membership_status text,
    add column membership_expires timestamptz, add constraint chk_membership_tier check (membership_tier in ('daily','weekly'));
    create table commander_membership_plans(id uuid primary key,venue_id integer,name text,tier text,is_active boolean,
      price_daily numeric,price_weekly numeric,price_monthly numeric,price_yearly numeric);
    insert into commander_membership_plans values ('${plan}',1,'Week Pass','weekly',true,null,25,null,null),
      ('${foreignPlan}',2,'Foreign','weekly',true,null,25,null,null),('${freePlan}',1,'Free','daily',true,0,null,null,null), ('${custom}',1,'Regulars','regulars',true,null,6,30,null);
    update commander_members set membership_tier='daily',membership_status='active',membership_expires='2026-12-01T12:30:00Z'
      where id='${member}';`);
  await sql(await readFile(new URL('../../supabase/migrations/20261211010000_commander_membership_cash_settlement.sql',import.meta.url),'utf8'));
  await assert.rejects(sql(`insert into commander_members(id,venue_id,membership_tier) values(gen_random_uuid(),2,'regulars')`), /Not Configured For This Club/);
  const sale = (op, price=25, planId=plan, id=member) =>
    `select commander_purchase_membership(1,'${id}','${planId}',${price},'cash','${actor}','Cashier','${op}',current_date,'America/Chicago')`;
  const cancel = (id, venue=1) =>
    `select commander_void_membership_purchase(${venue},'${id}','${actor}','Cashier','Test refund',current_date,current_date)`;
  const status = () => sql(`select jsonb_build_array(membership_tier,membership_status,membership_expires,time_balance_minutes,
    (select count(*) from commander_cash_transactions),(select count(*) from commander_cashier_memberships))
    from commander_members where id='${member}'`);
  const before = JSON.parse(await status()), op = randomUUID();
  await assert.rejects(sql(`set fixture.fail_post='membership'; ${sale(op)}`), /posting refused/);
  await assert.rejects(sql(sale(op,1)), /Price Changed/);
  await assert.rejects(sql(sale(op,25,plan,other)), /Member Card Not Found/);
  await assert.rejects(sql(sale(op,25,foreignPlan)), /Plan Is Unavailable/);
  await assert.rejects(sql(`set role authenticated; ${sale(op)}`), /permission denied/);
  await assert.rejects(sql('set role service_role; delete from commander_cashier_memberships'), /permission denied/);
  assert.deepEqual(JSON.parse(await status()), before);
  const receipts = (await Promise.all([sql(sale(op)),sql(sale(op))])).map(JSON.parse);
  assert.equal(receipts[0].transaction.id, receipts[1].transaction.id);
  assert.deepEqual(receipts.map(x=>x.replayed).sort(),[false,true]);
  const tx = receipts[0].transaction;
  assert.equal(tx.amount, 25);
  assert.equal(receipts[0].membership.membership_tier, 'weekly');
  assert.equal(receipts[0].expires_at, receipts[1].expires_at);
  const after = JSON.parse(await status());
  assert.deepEqual(after.slice(3), [before[3], before[4]+1, before[5]+1]);
  await assert.rejects(sql(sale(op,0,freePlan)), /Key Belongs/);
  await assert.rejects(sql(cancel(tx.id,2)), /Not Found At This Club/);
  await assert.rejects(sql(`set fixture.fail_post='void'; ${cancel(tx.id)}`), /posting refused/);
  assert.deepEqual(JSON.parse(await status()), after);
  assert.equal(await sql(`select voided_at is null from commander_cash_transactions where id='${tx.id}'`),'t');
  await sql('update commander_venue_settings set room_open=false where venue_id=1');
  assert.equal(JSON.parse(await sql(sale(op))).replayed,true);
  await assert.rejects(sql(sale(randomUUID())), /Day Is Closed/);
  await assert.rejects(sql(cancel(tx.id)), /Day Is Closed/);
  await sql('update commander_venue_settings set room_open=true where venue_id=1');
  const refunds=(await Promise.all([sql(cancel(tx.id)),sql(cancel(tx.id))])).map(JSON.parse);
  assert.deepEqual(refunds.map(x=>x.replayed).sort(),[false,true]);
  assert.deepEqual(JSON.parse(await status()),[...before.slice(0,4),after[4]+1,after[5]]);
  const free=JSON.parse(await sql(sale(randomUUID(),0,freePlan))).transaction;
  assert.equal(free.amount,0);
  const customSale=JSON.parse(await sql(sale(randomUUID(),30,custom)));
  assert.equal(customSale.membership.membership_tier,'regulars');
  await assert.rejects(sql(`update commander_members set membership_tier='regulars' where id='${other}'`), /Not Configured For This Club/);
  const latest=JSON.parse(await sql(sale(randomUUID()))).transaction;
  await assert.rejects(sql(cancel(free.id)), /Membership Changed After/);
  await sql(`update commander_members set membership_status='suspended' where id='${member}'`);
  await assert.rejects(sql(cancel(latest.id)), /Membership Changed After/);
  await assert.rejects(sql(sale(randomUUID())), /Card Is Restricted/);
  const legacy = randomUUID();
  await sql(`insert into commander_cash_transactions(id,venue_id,player_name,type,amount)
    values ('${legacy}',1,'Test Player','membership',25)`);
  await assert.rejects(sql(cancel(legacy)), /No Verified Prior Membership State/);
  assert.equal(await sql(`select count(*) from commander_cash_transactions where id in ('${free.id}','${latest.id}','${legacy}') and voided_at is not null`),'0');
  console.log('Membership settlement verified: atomic purchase and reversal, exact prior state, zero-price plan, replay, scope, authorization, changed or legacy member state, and preserved prepaid minutes.');
}
