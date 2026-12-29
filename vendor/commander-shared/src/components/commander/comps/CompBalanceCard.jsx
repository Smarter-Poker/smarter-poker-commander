/**
 * CompBalanceCard Component
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5 / Phase 11 5-Locale & #SMARTERDESIGN Convergence
 * Dark industrial sci-fi gaming theme
 */
import React from 'react';
import { Wallet, TrendingUp, Gift, History, Lock } from 'lucide-react';

export default function CompBalanceCard({
  balance,
  venueName,
  onViewHistory,
  onRedeem,
  compact = false,
  t = null,
}) {
  const tr = (key, fallback) =>
    typeof t === 'function' && t(key) && t(key) !== key ? t(key) : fallback;

  if (!balance) {
    return (
      <div className="cmd-panel p-4 text-center">
        <Wallet size={24} className="mx-auto text-[#8FA6BE] mb-2" />
        <p className="text-[#9FB3C8] text-sm">{tr('comp_balance_empty', 'No Comp Balance')}</p>
      </div>
    );
  }

  const currentBalance = parseFloat(balance.current_balance) || 0;
  const lifetimeEarned = parseFloat(balance.lifetime_earned) || 0;
  const lifetimeRedeemed = parseFloat(balance.lifetime_redeemed) || 0;

  if (compact) {
    return (
      <div className="cmd-panel p-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center"
            style={{ backgroundColor: '#1054AE20' }}
          >
            <Wallet size={20} className="text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-xs text-[#9FB3C8]">{tr('comp_balance_title', 'Comp Balance')}</div>
            <div className="text-lg font-bold text-white">
              ${currentBalance.toFixed(2)}
            </div>
          </div>
        </div>
        {onRedeem && currentBalance > 0 && (
          <button
            onClick={onRedeem}
            className="cmd-btn cmd-btn-primary min-h-[44px] px-3 py-1.5 text-sm"
          >
            {tr('comp_balance_redeem_btn', 'Redeem')}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="cmd-panel overflow-hidden">
      {/* Header */}
      <div className="p-4 border-b border-[#445E77]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center"
              style={{ backgroundColor: '#1054AE20' }}
            >
              <Wallet size={24} className="text-[#F2F7FF]" />
            </div>
            <div>
              <h3 className="font-semibold text-white">{tr('comp_balance_title', 'Comp Balance')}</h3>
              {venueName && (
                <p className="text-sm text-[#9FB3C8]">{venueName}</p>
              )}
            </div>
          </div>
          {balance.is_frozen && (
            <div className="flex items-center gap-1 text-red-400 text-sm">
              <Lock size={14} />
              {tr('comp_balance_frozen', 'Frozen')}
            </div>
          )}
        </div>
      </div>

      {/* Balance */}
      <div className="p-6 text-center">
        <div className="text-4xl font-bold text-[#F2F7FF]">
          ${currentBalance.toFixed(2)}
        </div>
        <div className="text-sm text-[#8FA6BE] mt-1">
          {tr('comp_balance_available', 'Available Balance')}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-px bg-[#445E77]">
        <div className="p-4 text-center bg-[#132240]">
          <div className="flex items-center justify-center gap-1 text-[#9FB3C8] mb-1">
            <TrendingUp size={14} />
            <span className="text-xs">{tr('comp_balance_lifetime_earned', 'Lifetime Earned')}</span>
          </div>
          <div className="text-lg font-semibold text-white">
            ${lifetimeEarned.toFixed(2)}
          </div>
        </div>
        <div className="p-4 text-center bg-[#132240]">
          <div className="flex items-center justify-center gap-1 text-[#9FB3C8] mb-1">
            <Gift size={14} />
            <span className="text-xs">{tr('comp_balance_total_redeemed', 'Total Redeemed')}</span>
          </div>
          <div className="text-lg font-semibold text-white">
            ${lifetimeRedeemed.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Last Activity */}
      {(balance.last_earned_at || balance.last_redeemed_at) && (
        <div className="px-4 py-3 border-t border-[#445E77] text-xs text-[#8FA6BE]">
          {balance.last_earned_at && (
            <div>Last Earned: {new Date(balance.last_earned_at).toLocaleDateString()}</div>
          )}
        </div>
      )}

      {/* Actions */}
      {(onViewHistory || onRedeem) && (
        <div className="p-4 flex gap-2 border-t border-[#445E77] bg-[#0B1426]">
          {onViewHistory && (
            <button
              onClick={onViewHistory}
              className="cmd-btn cmd-btn-secondary min-h-[44px] flex-1 flex items-center justify-center gap-2 py-2 text-sm"
            >
              <History size={16} />
              {tr('comp_balance_history_btn', 'History')}
            </button>
          )}
          {onRedeem && (
            <button
              onClick={onRedeem}
              disabled={currentBalance <= 0 || balance.is_frozen}
              className="cmd-btn cmd-btn-primary min-h-[44px] flex-1 flex items-center justify-center gap-2 py-2 text-sm disabled:opacity-50"
            >
              <Gift size={16} />
              {tr('comp_balance_redeem_btn', 'Redeem')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
