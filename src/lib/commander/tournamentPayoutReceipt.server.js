import { createHash } from 'node:crypto';

const BUST_PAYOUT_SOURCE = 'tournament_bust_payout';
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function payoutEvidence(entry) {
  if (!entry || !['eliminated', 'winner'].includes(entry.status) || entry.metadata?.won_seat) return null;
  const amount = Number(entry.payout_amount);
  const position = Number(entry.finish_position);
  const generation = entry.status === 'winner' ? entry.metadata?.won_at : entry.eliminated_at;
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(position) || position < 1 ||
      position !== Number(entry.payout_position) || !Number.isFinite(Date.parse(generation))) return null;
  return { entry_id: entry.id, status: entry.status, amount, position, generation };
}

export async function enqueueRecordedBustPayout(supabase, { tournament, entry, staffId }) {
  const evidence = payoutEvidence(entry);
  if (!evidence || entry.paid_at || entry.payout_status === 'paid') return { job: null };
  try {
    const [{ data: venue, error: venueError }, { data: settings, error: settingsError }] = await Promise.all([
      supabase.from('poker_venues').select('name').eq('id', tournament.venue_id).maybeSingle(),
      supabase.from('commander_venue_settings').select('club_logo_url').eq('venue_id', tournament.venue_id).maybeSingle(),
    ]);
    if (venueError || settingsError) throw venueError || settingsError;

    const hash = createHash('sha256')
      .update(JSON.stringify([BUST_PAYOUT_SOURCE, tournament.id, evidence])).digest('hex');
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const name = entry.profiles?.display_name || entry.player_name || 'Player';
    const receipt = {
      receipt_kind: 'cashier_receipt',
      venue_name: venue?.name,
      venue_logo_url: settings?.club_logo_url,
      title: 'TOURNAMENT PAYOUT DUE',
      copyLabel: 'CUSTOMER COPY',
      lines: [
        { label: 'Tournament', value: tournament.name || 'Tournament' },
        { label: 'Player', value: name },
        { label: 'Finish', value: `#${evidence.position}` },
        { label: 'Payout Due', value: currency.format(evidence.amount) },
        { label: 'Recorded', value: new Date(evidence.generation).toISOString() },
        { label: 'Reference', value: id },
      ],
      footer: ['PAYOUT DUE AT CAGE', 'Cage Must Verify The Current Payout Record Before Payment.'],
    };
    const row = {
      id,
      venue_id: tournament.venue_id,
      tournament_id: tournament.id,
      job_type: 'payout',
      status: 'queued',
      title: `Tournament Payout Due, ${name}`.slice(0, 150),
      payload: { receipts: [receipt], tournament_bust_payout: evidence, print_role: 'tournament' },
      receipt_count: 1,
      source: BUST_PAYOUT_SOURCE,
      created_by: staffId || null,
    };
    const { data: job, error } = await supabase.from('commander_print_jobs').insert(row).select('id,status').maybeSingle();
    if (!error) return { job };
    if (error.code !== '23505') throw error;
    const { data: existing, error: readError } = await supabase.from('commander_print_jobs')
      .select('id,status').eq('id', id).eq('venue_id', tournament.venue_id).eq('tournament_id', tournament.id)
      .eq('source', BUST_PAYOUT_SOURCE).maybeSingle();
    if (readError || !existing) throw readError || error;
    return { job: existing };
  } catch (error) {
    console.error('[tournament payout due print] queue unavailable', { entryId: entry.id, code: error?.code });
    return { job: null, error: 'Payout Recorded. The Receipt Could Not Be Queued.' };
  }
}

export async function canPrintRecordedBustPayout(supabase, job) {
  const saved = job.payload?.tournament_bust_payout;
  if (!saved) return job.source !== BUST_PAYOUT_SOURCE;
  const { data: entry, error } = await supabase.from('commander_tournament_entries')
    .select('id,status,eliminated_at,finish_position,payout_amount,payout_position,paid_at,payout_status,metadata')
    .eq('id', saved.entry_id).eq('tournament_id', job.tournament_id).maybeSingle();
  if (error) throw error;
  if (entry?.paid_at || entry?.payout_status === 'paid') return false;
  const current = payoutEvidence(entry);
  if (!current || !Object.keys(current).every((key) => current[key] === saved[key])) return false;
  // Payment can already exist in the ledger even if an entry status update was interrupted.
  const { data: payments, error: paymentError } = await readLiveTournamentPayouts(supabase, job, entry.id);
  if (paymentError) throw paymentError;
  return payments.length === 0;
}

export async function readLiveTournamentPayouts(supabase, { venue_id: venueId, tournament_id: tournamentId }, entryId) {
  const prefix = `tournament-payout:${entryId}`;
  const { data, error } = await supabase.from('commander_cash_transactions')
    .select('id, type, amount, payment_method, player_name, idempotency_key, created_at, voided_at')
    .eq('venue_id', venueId).eq('tournament_id', tournamentId)
    .eq('type', 'cash_out').is('voided_at', null)
    .like('idempotency_key', `${prefix}%`).limit(10);
  return {
    data: (data || []).filter(row => row.type === 'cash_out' && !row.voided_at &&
      (row.idempotency_key === prefix || row.idempotency_key?.startsWith(`${prefix}:`))),
    error,
  };
}
