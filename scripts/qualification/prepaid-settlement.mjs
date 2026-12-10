import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function qualifyPrepaidSettlement(sql, { member, other, actor }) {
  await sql(`alter table commander_members add column first_name text default 'Test', add column last_name text default 'Player';
    create table commander_venue_settings(venue_id bigint primary key, room_open boolean,time_billing_rate numeric,bulk_time_packages jsonb);
    create table commander_day_closes(venue_id bigint,close_date date);
    create table commander_cash_transactions(id uuid primary key default gen_random_uuid(),venue_id bigint not null,session_id uuid,
      player_name text not null,type text not null,amount numeric(10,2) not null,chip_count numeric,payment_method text,processed_by uuid,
      notes text,idempotency_key text unique,voided_at timestamptz,voided_by uuid,void_reason text,created_at timestamptz default now());
    insert into commander_venue_settings values(1,true,12,'[]'),(2,true,12,'[]');`);
  await sql(await readFile(new URL('../../supabase/migrations/20261211004000_commander_prepaid_cash_settlement.sql',import.meta.url),'utf8'));
  await sql(`create function fixture_cash_failure() returns trigger language plpgsql as $$
    begin if new.type=current_setting('fixture.fail_post',true) then raise exception 'posting refused'; end if; return new; end $$;
    create trigger fixture_cash_failure before insert on commander_cash_transactions for each row execute function fixture_cash_failure();`);
  const sale = (op, minutes=60, amount=12, id=member,venue=1) => `select commander_purchase_card_time(${venue},'${id}',${minutes},${amount},'cash','${actor}','Cashier','${op}',current_date)`;
  const cancel = (id,venue=1) => `select commander_void_card_time_purchase(${venue},'${id}','${actor}','Cashier','Test void',current_date,current_date)`;
  const snapshot = () => sql(`select jsonb_build_array((select count(*) from commander_cash_transactions),
      (select count(*) from commander_card_time_receipts),(select time_balance_minutes from commander_members where id='${member}'))`);
  const before = await snapshot();
  const op = randomUUID();
  await assert.rejects(sql(`set fixture.fail_post='time_purchase'; ${sale(op)}`),/posting refused/);
  await assert.rejects(sql(sale(op,60,12,other)),/not found at this club/);
  await assert.rejects(sql(sale(op,60,1)),/price changed/);
  assert.equal(await snapshot(),before);
  const purchases = (await Promise.all([sql(sale(op)),sql(sale(op))])).map(JSON.parse);
  assert.equal(purchases[0].transaction.id,purchases[1].transaction.id);
  assert.deepEqual(purchases.map(x=>x.replayed).sort(),[false,true]);
  const tx=purchases[0].transaction;
  assert.ok(tx.prepaid_receipt_id);
  assert.equal(tx.type,'time_purchase');
  assert.equal(tx.amount,12);
  const purchased = await snapshot();
  assert.equal(JSON.parse(purchased)[2]-JSON.parse(before)[2],60);
  await assert.rejects(sql(sale(op,120,24)),/another transaction/);
  await assert.rejects(sql(cancel(tx.id,2)),/not found at this club/);
  await assert.rejects(sql(`set fixture.fail_post='void'; ${cancel(tx.id)}`),/posting refused/);
  assert.equal(await snapshot(),purchased);
  assert.equal(await sql(`select voided_at is null from commander_cash_transactions where id='${tx.id}'`),'t');
  await sql("insert into commander_day_closes values(1,current_date); update commander_venue_settings set room_open=false where venue_id=1");
  assert.equal(JSON.parse(await sql(sale(op))).replayed,true);
  await assert.rejects(sql(sale(randomUUID())),/day is closed/);
  await assert.rejects(sql(cancel(tx.id)),/day is closed/);
  await sql("update commander_venue_settings set room_open=true where venue_id=1");
  const voids=(await Promise.all([sql(cancel(tx.id)),sql(cancel(tx.id))])).map(JSON.parse);
  assert.deepEqual(voids.map(x=>x.replayed).sort(),[false,true]);
  assert.equal(voids[0].transaction.prepaid_void_receipt_id,voids[1].transaction.prepaid_void_receipt_id);
  assert.equal(JSON.parse(await snapshot())[2],JSON.parse(before)[2]);
  assert.equal(await sql("select count(*) from commander_cash_transactions where type='void'"),'1');
  const unlinked=randomUUID(),session=randomUUID(),legacy=randomUUID();
  await sql(`insert into commander_cash_transactions(id,venue_id,session_id,player_name,type,amount,notes,idempotency_key)
    values ('${unlinked}',1,null,'Test Player','time_purchase',12,'Time Purchase: 60 minutes',null),
    ('${session}',1,gen_random_uuid(),'Test Player','time_purchase',12,'Session Payment',null),
    ('${legacy}',1,null,'Test Player','time_purchase',12,'Time Purchase: 60 minutes (1 Hour) [MEMBER:${member}]','cashier:1:cashier_time_12345678');`);
  await assert.rejects(sql(cancel(unlinked)),/no verified member card/);
  await assert.rejects(sql(cancel(session)),/not found at this club/);
  await assert.rejects(sql(cancel(legacy)),/Insufficient card time/);
  assert.equal(await sql(`select voided_at is null from commander_cash_transactions where id='${legacy}'`),'t');
  await sql(`update commander_members set time_balance_minutes=60 where id='${member}'`);
  assert.equal(JSON.parse(await sql(cancel(legacy))).balance,0);
  await assert.rejects(sql(`set role authenticated; ${sale(randomUUID())}`),/permission denied/);
  console.log('Prepaid cash settlement verified: atomic purchase/void rollback, concurrent replay, card scope, closed day, price validation, legacy linkage, spent minutes, permissions and unchanged session payments.');
}
