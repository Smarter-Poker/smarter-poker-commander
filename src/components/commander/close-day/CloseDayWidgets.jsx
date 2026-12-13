/**
 * Shared UI widgets for Close Day steps (CheckItem, AdvisoryItem, StatCard, AccountingDigestBar).
 */
import { CheckCircle2, XCircle, FileSpreadsheet, Loader2, Send } from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { SatinButton } from '../shared/Satin';

export function CheckItem({ label, detail, ok }) {
  return (
    <div
      className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${
        ok ? 'bg-[#1054AE]/10 border-[#1054AE]/30' : 'bg-[#EF4444]/10 border-[#EF4444]/30'
      }`}
    >
      {ok
        ? <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
        : <XCircle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />}
      <div>
        <p className={`text-sm font-semibold ${ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>{label}</p>
        <p className="text-xs text-[#BDD0E2]">{detail}</p>
      </div>
    </div>
  );
}

export function AdvisoryItem({ icon: Icon, label, detail, ok, actionLabel, actionDisabled, onAction }) {
  return (
    <div
      className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border ${
        ok ? 'bg-[#0A1829] border-[#445E77]' : 'bg-[#1054AE]/10 border-[#1054AE]/35'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <Icon className="w-5 h-5 flex-shrink-0 text-[#F2F7FF]" />
        <div className="min-w-0">
          <p className={`text-sm font-semibold ${ok ? 'text-white' : 'text-[#F2F7FF]'}`}>{label}</p>
          <p className="text-xs text-[#BDD0E2] truncate">{detail}</p>
        </div>
      </div>
      {actionLabel && onAction && (
        <SatinButton
          variant="primary"
          size="sm"
          disabled={actionDisabled}
          onClick={onAction}
          className="min-h-[44px] px-3 text-xs font-semibold flex-shrink-0"
        >
          {actionLabel}
        </SatinButton>
      )}
    </div>
  );
}

export function StatCard({ label, value, color }) {
  return (
    <CommanderMetricCard
      label={label}
      value={value}
      color={color}
      className="p-3 text-lg"
    />
  );
}

export function AccountingDigestBar({
  digestPhone,
  onDigestPhoneChange,
  sendingDigest,
  digestPreview,
  onQuickBooks,
  onXero,
  onSendDigest,
}) {
  return (
    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">Accounting &amp; Owner Digest</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onQuickBooks}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#F2F7FF]" /> QuickBooks CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onXero}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#F2F7FF]" /> Xero CSV
          </SatinButton>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="tel"
          value={digestPhone}
          onChange={(e) => onDigestPhoneChange(e.target.value)}
          placeholder="Owner SMS Phone (Optional)"
          aria-label="Owner Phone For SMS Digest"
          className="flex-1 px-3 py-2 bg-[#132A42] border border-[#445E77] rounded-lg text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
        />
        <SatinButton
          variant="primary"
          size="sm"
          onClick={onSendDigest}
          disabled={sendingDigest}
          className="min-h-[44px] px-4 text-xs font-semibold flex items-center justify-center gap-1.5"
        >
          {sendingDigest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          {sendingDigest ? 'Sending Digest...' : 'Send Owner EOD Digest'}
        </SatinButton>
      </div>

      {digestPreview && (
        <div className="bg-[#040D18] border border-[#2A4560] rounded-lg p-3 text-xs text-[#BDD0E2] whitespace-pre-wrap">
          {digestPreview}
        </div>
      )}
    </div>
  );
}
