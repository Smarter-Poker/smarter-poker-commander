/**
 * The Analytics tab, with Promotion Results. Moved out of pages/commander/promotions.js on 2026-12-11
 * (lane 3) so each tab loads with next/dynamic when it is first opened. The
 * page keeps the state and the handlers and passes them in `ctx`; nothing in
 * the tab's behaviour changed.
 */
import dynamic from 'next/dynamic';
import { Award, BarChart3, CheckCircle, DollarSign, Gift } from 'lucide-react';
import { canDo } from '../../../../lib/commander/promotionRoles';
const PromotionResultsPanel = dynamic(() => import('../PromotionResultsPanel'), { ssr: false });

export default function AnalyticsTab({ ctx }) {
  const {
    analytics, staff, venueId,
  } = ctx;
  return (
      /* Analytics Tab */
      <div>
        <h2 style={{ fontSize: 18, fontWeight: 700, color: '#F2F7FF', marginBottom: 20 }}>Promotions Analytics</h2>
        <PromotionResultsPanel venueId={venueId} canRead={canDo(staff, 'promotions.results')} />
        {analytics ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14, marginBottom: 16 }}>
              {[
                { label: 'Total Promotions', value: analytics.total, color: '#1981EC', icon: Gift },
                { label: 'Active Now', value: analytics.activeCount, color: '#5AA9FF', icon: CheckCircle },
                { label: 'Total Awarded', value: analytics.totalAwarded, color: '#22D3EE', icon: Award },
                { label: 'Total Value', value: `$${analytics.totalValue.toLocaleString()}`, color: '#38BDF8', icon: DollarSign },
                { label: 'Avg Per Award', value: analytics.avgPerAward > 0 ? `$${analytics.avgPerAward.toLocaleString()}` : '-', color: '#22D3EE', icon: BarChart3 },
              ].map((card, i) => {
                const CardIcon = card.icon;
                return (
                  <div key={i} style={{
                    background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12,
                    padding: 18, display: 'flex', flexDirection: 'column', gap: 8,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div style={{ width: 32, height: 32, borderRadius: 8, background: `${card.color}15`, border: `1px solid ${card.color}30`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <CardIcon size={16} color={card.color} />
                      </div>
                      <span style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 500 }}>{card.label}</span>
                    </div>
                    <span style={{ fontSize: 24, fontWeight: 800, color: '#F2F7FF' }}>{card.value}</span>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap' }}>
              {[
                { label: 'Draft', value: analytics.draftCount, color: '#9FB3C8' },
                { label: 'Active', value: analytics.activeCount, color: '#5AA9FF' },
                { label: 'Expired', value: analytics.expiredCount, color: '#EF4444' },
                { label: 'Paused', value: analytics.pausedCount, color: '#22D3EE' },
              ].map((s, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', borderRadius: 20, background: '#0A1829', border: '1px solid #2A4560' }}>
                  <div style={{ width: 8, height: 8, borderRadius: '50%', background: s.color }} />
                  <span style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 500 }}>{s.label}: <strong style={{ color: '#F2F7FF' }}>{s.value}</strong></span>
                </div>
              ))}
            </div>

            <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, overflow: 'hidden' }}>
              <div style={{ padding: '14px 18px', borderBottom: '1px solid #2A4560' }}>
                <h3 style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>By Promotion Type</h3>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #2A4560' }}>
                    <th style={{ textAlign: 'left', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Type</th>
                    <th style={{ textAlign: 'center', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Count</th>
                    <th style={{ textAlign: 'center', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Awarded</th>
                    <th style={{ textAlign: 'right', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Total Value</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(analytics.byType || {}).map(([type, data]) => (
                    <tr key={type} style={{ borderBottom: '1px solid #132A42' }}>
                      <td style={{ padding: '10px 18px', fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>
                        {type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}
                      </td>
                      <td style={{ padding: '10px 18px', fontSize: 13, color: '#BDD0E2', textAlign: 'center' }}>{data.count}</td>
                      <td style={{ padding: '10px 18px', fontSize: 13, color: '#BDD0E2', textAlign: 'center' }}>{data.awarded}</td>
                      <td style={{ padding: '10px 18px', fontSize: 13, color: '#5AA9FF', fontWeight: 600, textAlign: 'right' }}>${data.value.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div style={{ textAlign: 'center', padding: '60px 0', color: '#9FB3C8' }}>
            <BarChart3 size={48} style={{ margin: '0 auto 12px', opacity: 0.3 }} />
            <p>No Promotion Data Available</p>
          </div>
        )}
      </div>
  );
}
