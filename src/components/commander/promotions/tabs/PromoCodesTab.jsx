/**
 * The Promo Codes tab. Moved out of pages/commander/promotions.js on 2026-12-11
 * (lane 3) so each tab loads with next/dynamic when it is first opened. The
 * page keeps the state and the handlers and passes them in `ctx`; nothing in
 * the tab's behaviour changed.
 */
import { Edit, Loader2, Plus, Target, ToggleLeft, ToggleRight, Trash2 } from 'lucide-react';

export default function PromoCodesTab({ ctx }) {
  const {
    deletePromoCode, openEditPromoCode, promoCodes, promoCodesLoading, seedPremadePromos, seedingPromos,
    togglePromoCode,
  } = ctx;
  return (
      /* Promo Codes Tab */
      <>
        {promoCodesLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
            <Loader2 size={32} color="#F2F7FF" className="animate-spin" />
          </div>
        ) : promoCodes.length === 0 ? (
          <div style={{
            background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
            padding: '48px 24px', textAlign: 'center',
          }}>
            <Target size={48} color="#2A4560" style={{ margin: '0 auto 12px' }} />
            <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 500, marginBottom: 6 }}>
              No Promo Codes Yet
            </p>
            <p style={{ color: '#9FB3C8', fontSize: 13, marginBottom: 16 }}>
              Click &quot;Load 25 Pre-Made&quot; Above To Add Ready-To-Use Promo Codes
            </p>
            <button
              type="button"
              onClick={seedPremadePromos}
              disabled={seedingPromos}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '10px 24px', borderRadius: 8,
                background: '#1054AE', color: '#fff',
                border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                opacity: seedingPromos ? 0.5 : 1,
              }}
            >
              {seedingPromos ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
              Load 25 Pre-Made Promo Codes
            </button>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <p style={{ fontSize: 13, color: '#9FB3C8', margin: 0 }}>
                {promoCodes.length} Promo Codes · {promoCodes.filter(c => c.is_active).length} Active
              </p>
            </div>
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))',
              gap: 14,
            }}>
              {promoCodes.map(code => (
                <div key={code.id} style={{
                  minWidth: 0,
                  background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, padding: 16,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        background: 'rgba(16, 84, 174,0.15)', color: '#F2F7FF',
                        padding: '3px 10px', borderRadius: 6,
                        fontFamily: 'monospace', fontSize: 13, fontWeight: 700,
                        border: '1px solid rgba(16, 84, 174,0.3)',
                      }}>{code.code}</span>
                      <span style={{
                        fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                        background: code.is_active ? '#1054AE' : '#2A4560',
                        color: code.is_active ? '#FFFFFF' : '#BDD0E2',
                        border: `1px solid ${code.is_active ? '#1054AE' : '#3A5873'}`,
                      }}>
                        {code.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => togglePromoCode(code)}
                      aria-label={`Toggle ${code.code}`}
                      style={{
                        background: 'none', border: 'none', padding: 4, cursor: 'pointer',
                        color: code.is_active ? '#F2F7FF' : '#9FB3C8',
                      }}
                    >
                      {code.is_active ? <ToggleRight size={26} /> : <ToggleLeft size={26} />}
                    </button>
                  </div>
                  <p style={{ fontSize: 13, color: '#F2F7FF', marginBottom: 6, lineHeight: 1.4 }}>{code.description}</p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: '#9FB3C8' }}>
                    <span>Type: {(code.reward_type || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}</span>
                    <span>Value: {code.reward_value}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: '#9FB3C8', marginTop: 4 }}>
                    <span>Uses: {code.promo_code_redemptions?.[0]?.count || code.times_used || 0}{code.max_uses ? ` / ${code.max_uses}` : ' / Unlimited'}</span>
                    {code.expires_at && <span>Exp: {new Date(code.expires_at).toLocaleDateString()}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 12, paddingTop: 10, borderTop: '1px solid #2A4560' }}>
                    <button
                      type="button"
                      onClick={() => openEditPromoCode(code)}
                      style={{
                        flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                        padding: '9px 12px', borderRadius: 8,
                        background: 'transparent', color: '#F2F7FF',
                        border: '1px solid #2A4560', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                      }}
                    >
                      <Edit size={13} />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => deletePromoCode(code)}
                      style={{
                        flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                        padding: '9px 12px', borderRadius: 8,
                        background: 'transparent', color: '#EF4444',
                        border: '1px solid rgba(239,68,68,0.35)', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                      }}
                    >
                      <Trash2 size={13} />
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </>
  );
}
