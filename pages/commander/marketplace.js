/**
 * Staff Marketplace Management Page
 * Browse and book freelance dealers, rent equipment, track & cancel venue bookings/rentals,
 * and list spare room equipment for rent.
 * #SMARTERDESIGN theme
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Users,
  Package,
  Star,
  MapPin,
  Calendar,
  CheckCircle,
  Search,
  Loader2,
  X,
  RefreshCw,
  ClipboardList,
  Plus,
  AlertTriangle,
  ShieldCheck,
  XCircle
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { busEmit } from '../../src/engine/EventBus';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDebounce from '../../src/hooks/useDebounce';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../src/lib/commander/apiShape';
import { diffDaysKeys } from '../../src/lib/commander/businessDate';
import { useBusinessToday } from '../../src/hooks/useVenueTimeZone';

const GAME_TYPES = [
  { id: 'all', label: 'All Games' },
  { id: 'nlhe', label: 'NLH' },
  { id: 'plo', label: 'PLO' },
  { id: 'plo8', label: 'PLO8' },
  { id: 'mixed', label: 'Mixed' },
  { id: 'stud', label: 'Stud' },
  { id: 'razz', label: 'Razz' },
  { id: 'omaha', label: 'Omaha' }
];

const MAX_RATE_OPTIONS = [
  { value: '', label: 'Any Rate' },
  { value: '100', label: 'Up To $100/Day' },
  { value: '250', label: 'Up To $250/Day' },
  { value: '500', label: 'Up To $500/Day' }
];

const EQUIPMENT_CATEGORIES = [
  'Poker Tables',
  'Shufflers',
  'Chip Sets',
  'TV Displays',
  'Lighting & Audio',
  'RFID Gear',
  'Other'
];

const HELP_STEPS = [
  {
    title: 'Filter Dealers & Equipment',
    body: 'Use Game Type Chips, Verified Only, Category Filters, And Max Daily Rate To Narrow Listings Instantly.'
  },
  {
    title: 'Track Bookings & Rentals',
    body: 'Open The My Bookings & Rentals Tab To Review Active Requests, Totals, And Cancel Pending Orders.'
  },
  {
    title: 'List Spare Club Equipment',
    body: 'Tap List Equipment To Offer Extra Tables, Shufflers, Or Chip Sets To Nearby Poker Rooms.'
  }
];

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

/**
 * Mirror exact server rental calculation (pages/api/marketplace/equipment/[id]/rent.js)
 * including weekly_rate pricing and deposit_required (MK-P0-2).
 */
export function calculateRentalQuote(equipment, startDate, endDate) {
  if (!startDate || !endDate) {
    return { valid: false, invalidRange: false, days: 0, rentalType: 'daily', subtotal: 0, deposit: Number(equipment?.deposit_required) || 0 };
  }
  const dayDiff = diffDaysKeys(startDate, endDate);
  if (!Number.isFinite(dayDiff) || dayDiff < 0) {
    return { valid: false, invalidRange: true, days: 0, rentalType: 'daily', subtotal: 0, deposit: Number(equipment?.deposit_required) || 0 };
  }
  const days = dayDiff + 1;
  const dailyRate = equipment?.daily_rate != null ? Number(equipment.daily_rate) : 50;
  const weeklyRate = equipment?.weekly_rate != null ? Number(equipment.weekly_rate) : null;
  let rentalType = 'daily';
  let subtotal;
  if (days >= 7 && weeklyRate && weeklyRate > 0) {
    rentalType = 'weekly';
    const weeks = Math.floor(days / 7);
    const remainingDays = days % 7;
    subtotal = (weeks * weeklyRate) + (remainingDays * (dailyRate || 0));
  } else {
    subtotal = days * dailyRate;
  }
  const deposit = equipment?.deposit_required != null ? Number(equipment.deposit_required) : 0;
  return { valid: true, invalidRange: false, days, rentalType, subtotal, deposit };
}

function RentEquipmentModal({ isOpen, onClose, equipment, venueId, onSuccess }) {
  const today = useBusinessToday();
  const [formData, setFormData] = useState({ start_date: '', end_date: '', notes: '' });
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const closeTimerRef = useRef(null);

  // MK-P0-6: Reset form state whenever equipment or open state changes, and clear timers on unmount
  useEffect(() => {
    setFormData({ start_date: '', end_date: '', notes: '' });
    setSuccess(false);
    setErrorMsg(null);
    setSubmitting(false);
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [isOpen, equipment?.id]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const quote = useMemo(
    () => calculateRentalQuote(equipment, formData.start_date, formData.end_date),
    [equipment, formData.start_date, formData.end_date]
  );

  async function handleSubmit() {
    if (!formData.start_date || !formData.end_date) return;
    if (quote.invalidRange) {
      setErrorMsg('End Date Must Be On Or After Start Date.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await commanderFetch(`/api/commander/marketplace/equipment/${equipment.id}/rent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          start_date: formData.start_date,
          end_date: formData.end_date,
          notes: formData.notes
        })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setErrorMsg(extractApiError(json, `Rental Request Failed (${res.status})`));
        return;
      }

      setSuccess(true);
      onSuccess?.();
      closeTimerRef.current = setTimeout(() => {
        onClose();
      }, 1800);
    } catch (error) {
      console.warn('Rent equipment failed:', error);
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen || !equipment) return null;

  return (
    <div
      className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Request Equipment Rental"
    >
      <div
        className="cmd-panel cmd-corner-lights w-full max-w-md max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h3 className="text-lg font-semibold text-white">Request Equipment Rental</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Rental Modal"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        {success ? (
          <div className="p-8 text-center">
            <CheckCircle className="w-12 h-12 text-[#5AA9FF] mx-auto mb-3" />
            <p className="font-semibold text-white">Rental Request Sent</p>
            <p className="text-sm text-[#BDD0E2] mt-1">The Equipment Owner Will Be Notified.</p>
          </div>
        ) : (
          <>
            <div className="p-4 space-y-4">
              {errorMsg && (
                <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
                  {errorMsg}
                </div>
              )}

              <div className="flex items-center gap-3 p-3 bg-[#132A42] rounded-lg">
                <div className="w-12 h-12 bg-[#5AA9FF]/15 rounded-lg flex items-center justify-center shrink-0">
                  <Package className="w-6 h-6 text-[#5AA9FF]" />
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-white truncate">{equipment.name}</p>
                  <p className="text-xs text-[#BDD0E2]">
                    ${Number(equipment.daily_rate || 50)}/Day
                    {equipment.weekly_rate ? ` • $${Number(equipment.weekly_rate)}/Week` : ''}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">Start Date</label>
                  <input
                    type="date"
                    value={formData.start_date}
                    onChange={(e) => { setErrorMsg(null); setFormData(prev => ({ ...prev, start_date: e.target.value })); }}
                    min={today || undefined}
                    className="cmd-input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">End Date</label>
                  <input
                    type="date"
                    value={formData.end_date}
                    onChange={(e) => { setErrorMsg(null); setFormData(prev => ({ ...prev, end_date: e.target.value })); }}
                    min={formData.start_date || today || undefined}
                    className="cmd-input w-full text-sm"
                  />
                </div>
              </div>

              {quote.invalidRange && (
                <p className="text-xs text-[#EF4444] font-semibold">
                  End Date Must Be On Or After Start Date.
                </p>
              )}

              <div className="p-3.5 bg-[#040D18] border border-[#2A4560] rounded-lg space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Duration</span>
                  <span className="font-medium text-white">
                    {quote.days > 0 ? `${quote.days} Day${quote.days > 1 ? 's' : ''}` : 'Select Dates'}
                    {quote.rentalType === 'weekly' ? ' (Weekly Rate Applied)' : ''}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Estimated Rental</span>
                  <span className="font-semibold text-white">${quote.subtotal.toLocaleString()}</span>
                </div>
                {quote.deposit > 0 && (
                  <div className="flex justify-between text-xs pt-1 border-t border-[#2A4560]">
                    <span className="text-[#93A9C0]">Refundable Deposit</span>
                    <span className="font-semibold text-[#86DAFF]">${quote.deposit.toLocaleString()}</span>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">Notes (Optional)</label>
                <textarea
                  value={formData.notes}
                  onChange={(e) => setFormData(prev => ({ ...prev, notes: e.target.value }))}
                  placeholder="Pickup Location, Special Requirements..."
                  rows={2}
                  className="cmd-input w-full resize-none text-sm"
                />
              </div>
            </div>

            <div className="p-4 border-t border-[#445E77]">
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!quote.valid || submitting}
                className="w-full min-h-[48px] bg-[#0C55C0] text-white font-semibold rounded-lg hover:bg-[#0C55C0] transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Package className="w-5 h-5" />}
                Send Rental Request
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function BookDealerModal({ isOpen, onClose, dealer, venueId, onSuccess }) {
  const today = useBusinessToday();
  const [formData, setFormData] = useState({ date: '', start_time: '18:00', hours: '8', notes: '' });
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const closeTimerRef = useRef(null);

  useEffect(() => {
    setFormData({ date: '', start_time: '18:00', hours: '8', notes: '' });
    setSuccess(false);
    setErrorMsg(null);
    setSubmitting(false);
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [isOpen, dealer?.id]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const parsedHours = Math.min(12, Math.max(1, parseInt(formData.hours, 10) || 1));

  async function handleSubmit() {
    if (!formData.date) return;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      // MK-P0-3: Let commanderFetch inject auth headers cleanly (no stale Bearer override)
      const res = await commanderFetch(`/api/commander/marketplace/dealers/${dealer.id}/book`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          date: formData.date,
          start_time: formData.start_time,
          hours: parsedHours,
          notes: formData.notes
        })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setErrorMsg(extractApiError(json, `Booking Request Failed (${res.status})`));
        return;
      }

      setSuccess(true);
      onSuccess?.();
      closeTimerRef.current = setTimeout(() => {
        onClose();
      }, 1800);
    } catch (error) {
      console.warn('Book dealer failed:', error);
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen || !dealer) return null;

  return (
    <div
      className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Book Freelance Dealer"
    >
      <div
        className="cmd-panel cmd-corner-lights w-full max-w-md max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h3 className="text-lg font-semibold text-white">Book Dealer</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Dealer Booking Modal"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        {success ? (
          <div className="p-8 text-center">
            <CheckCircle className="w-12 h-12 text-[#5AA9FF] mx-auto mb-3" />
            <p className="font-semibold text-white">Booking Request Sent</p>
            <p className="text-sm text-[#BDD0E2] mt-1">{dealer.name} Will Be Notified.</p>
          </div>
        ) : (
          <>
            <div className="p-4 space-y-4">
              {errorMsg && (
                <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
                  {errorMsg}
                </div>
              )}

              <div className="flex items-center gap-3 p-3 bg-[#132A42] rounded-lg">
                <div className="w-12 h-12 bg-[#0C55C0]/20 rounded-full flex items-center justify-center shrink-0">
                  <Users className="w-6 h-6 text-[#86DAFF]" />
                </div>
                <div>
                  <p className="font-semibold text-white">{dealer.name}</p>
                  <p className="text-xs text-[#BDD0E2]">${Number(dealer.hourly_rate || 25)}/Hr</p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">Date</label>
                <input
                  type="date"
                  value={formData.date}
                  onChange={(e) => setFormData(prev => ({ ...prev, date: e.target.value }))}
                  min={today || undefined}
                  className="cmd-input w-full text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">Start Time</label>
                  <input
                    type="time"
                    value={formData.start_time}
                    onChange={(e) => setFormData(prev => ({ ...prev, start_time: e.target.value }))}
                    className="cmd-input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">Hours (1 - 12)</label>
                  <input
                    type="number"
                    value={formData.hours}
                    onChange={(e) => setFormData(prev => ({ ...prev, hours: e.target.value }))}
                    onBlur={() => setFormData(prev => ({ ...prev, hours: String(Math.min(12, Math.max(1, parseInt(prev.hours, 10) || 1))) }))}
                    min="1"
                    max="12"
                    className="cmd-input w-full text-sm"
                  />
                </div>
              </div>

              <div className="p-3 bg-[#040D18] border border-[#2A4560] rounded-lg">
                <div className="flex justify-between text-sm">
                  <span className="text-[#BDD0E2]">Estimated Cost</span>
                  <span className="font-semibold text-white">
                    ${(Number(dealer.hourly_rate || 25) * parsedHours).toLocaleString()}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">Notes (Optional)</label>
                <textarea
                  value={formData.notes}
                  onChange={(e) => setFormData(prev => ({ ...prev, notes: e.target.value }))}
                  placeholder="Any Special Requirements..."
                  rows={2}
                  className="cmd-input w-full resize-none text-sm"
                />
              </div>
            </div>

            <div className="p-4 border-t border-[#445E77]">
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!formData.date || submitting}
                className="cmd-btn cmd-btn-primary w-full min-h-[48px] flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Calendar className="w-5 h-5" />}
                Send Booking Request
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ListEquipmentModal({ isOpen, onClose, onSuccess }) {
  const [formData, setFormData] = useState({
    name: '',
    category: 'Poker Tables',
    daily_rate: '',
    weekly_rate: '',
    deposit_required: '',
    service_area: '',
    description: ''
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    setFormData({
      name: '',
      category: 'Poker Tables',
      daily_rate: '',
      weekly_rate: '',
      deposit_required: '',
      service_area: '',
      description: ''
    });
    setErrorMsg(null);
    const handleKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  async function handleSubmit() {
    if (!formData.name.trim() || !formData.daily_rate) {
      setErrorMsg('Equipment Name And Daily Rate Are Required.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await commanderFetch('/api/commander/marketplace/equipment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: formData.name.trim(),
          category: formData.category,
          daily_rate: Number(formData.daily_rate),
          weekly_rate: formData.weekly_rate ? Number(formData.weekly_rate) : undefined,
          deposit_required: formData.deposit_required ? Number(formData.deposit_required) : 0,
          service_area: formData.service_area,
          description: formData.description.trim()
        })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setErrorMsg(extractApiError(json, `Failed To List Equipment (${res.status})`));
        return;
      }
      onSuccess?.();
      onClose();
    } catch {
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="List Spare Equipment For Rent"
    >
      <div
        className="cmd-panel cmd-corner-lights w-full max-w-md max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h3 className="text-lg font-semibold text-white">List Spare Equipment</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close List Equipment Modal"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          {errorMsg && (
            <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
              {errorMsg}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Equipment Name *</label>
            <input
              type="text"
              value={formData.name}
              onChange={(e) => setFormData(p => ({ ...p, name: e.target.value }))}
              placeholder="E.g. 9-Player LED Rail Poker Table"
              className="cmd-input w-full text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Category *</label>
              <select
                value={formData.category}
                onChange={(e) => setFormData(p => ({ ...p, category: e.target.value }))}
                className="cmd-input w-full text-sm"
              >
                {EQUIPMENT_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Daily Rate ($) *</label>
              <input
                type="number"
                min="1"
                value={formData.daily_rate}
                onChange={(e) => setFormData(p => ({ ...p, daily_rate: e.target.value }))}
                placeholder="125"
                className="cmd-input w-full text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Weekly Rate ($)</label>
              <input
                type="number"
                min="0"
                value={formData.weekly_rate}
                onChange={(e) => setFormData(p => ({ ...p, weekly_rate: e.target.value }))}
                placeholder="650"
                className="cmd-input w-full text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Deposit ($)</label>
              <input
                type="number"
                min="0"
                value={formData.deposit_required}
                onChange={(e) => setFormData(p => ({ ...p, deposit_required: e.target.value }))}
                placeholder="200"
                className="cmd-input w-full text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Service Area (Cities)</label>
            <input
              type="text"
              value={formData.service_area}
              onChange={(e) => setFormData(p => ({ ...p, service_area: e.target.value }))}
              placeholder="Austin, Round Rock, San Antonio"
              className="cmd-input w-full text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1">Description</label>
            <textarea
              rows={2}
              value={formData.description}
              onChange={(e) => setFormData(p => ({ ...p, description: e.target.value }))}
              placeholder="Condition, Dimensions, Pickup Or Delivery Terms..."
              className="cmd-input w-full text-sm resize-none"
            />
          </div>
        </div>

        <div className="p-4 border-t border-[#445E77]">
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            className="w-full min-h-[48px] bg-[#0C55C0] hover:bg-[#1981EC] text-white font-semibold rounded-lg flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
            Publish Equipment Listing
          </button>
        </div>
      </div>
    </div>
  );
}

function DealerCard({ dealer, onBook }) {
  const numericRating = dealer.rating != null && Number.isFinite(Number(dealer.rating))
    ? Number(dealer.rating).toFixed(1)
    : null;
  const serviceAreaLabel = Array.isArray(dealer.service_area) && dealer.service_area.length > 0
    ? dealer.service_area[0]
    : (typeof dealer.service_area === 'string' && dealer.service_area ? dealer.service_area : null);

  return (
    <div className="cmd-panel p-4 border border-[#2A4560] flex flex-col justify-between">
      <div>
        <div className="flex items-start justify-between mb-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 bg-[#0C55C0]/20 rounded-full flex items-center justify-center shrink-0">
              {dealer.avatar_url ? (
                <img src={dealer.avatar_url} alt={dealer.name} className="w-12 h-12 rounded-full object-cover" loading="lazy" />
              ) : (
                <Users className="w-6 h-6 text-[#86DAFF]" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h3 className="font-semibold text-white">{dealer.name}</h3>
                {dealer.verified && <CheckCircle className="w-4 h-4 text-[#5AA9FF]" />}
              </div>
              {numericRating && (
                <div className="flex items-center gap-1 text-sm text-[#00D4FF]">
                  <Star className="w-4 h-4 fill-current" />
                  <span>{numericRating}</span>
                  {dealer.reviews_count ? (
                    <span className="text-[#BDD0E2]">({dealer.reviews_count})</span>
                  ) : null}
                </div>
              )}
            </div>
          </div>
          <div className="text-right">
            <p className="font-semibold text-white">${Number(dealer.hourly_rate || 25)}/Hr</p>
            {dealer.experience_years ? (
              <p className="text-xs text-[#BDD0E2]">{dealer.experience_years}+ Years</p>
            ) : null}
          </div>
        </div>

        {dealer.bio && (
          <p className="text-sm text-[#BDD0E2] mb-3 line-clamp-2">{dealer.bio}</p>
        )}

        <div className="flex flex-wrap gap-1.5 mb-3">
          {asArray(dealer.games_offered).slice(0, 5).map((game) => (
            <span
              key={game}
              className="px-2 py-1 bg-[#132A42] rounded text-xs font-semibold text-white uppercase"
            >
              {game}
            </span>
          ))}
        </div>

        <div className="flex items-center gap-4 text-xs text-[#BDD0E2] mb-4">
          {serviceAreaLabel && (
            <span className="flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-[#38BDF8]" />
              {serviceAreaLabel}
            </span>
          )}
          {dealer.available_days && (
            <span className="flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-[#38BDF8]" />
              {Array.isArray(dealer.available_days) ? dealer.available_days.length : 7} Days
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => onBook(dealer)}
        className="cmd-btn cmd-btn-primary w-full min-h-[44px]"
      >
        Book Dealer
      </button>
    </div>
  );
}

function EquipmentCard({ equipment, onRent }) {
  // MK-P0-4: Read service_area array instead of nonexistent equipment.location
  const locationLabel = Array.isArray(equipment.service_area) && equipment.service_area.length > 0
    ? equipment.service_area.join(', ')
    : (equipment.location || 'Local Pickup');

  return (
    <div className="cmd-panel p-4 border border-[#2A4560] flex flex-col justify-between">
      <div>
        <div className="flex items-start gap-3 mb-3">
          <div className="w-12 h-12 bg-[#5AA9FF]/15 rounded-lg flex items-center justify-center shrink-0">
            <Package className="w-6 h-6 text-[#5AA9FF]" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="font-semibold text-white truncate">{equipment.name}</h3>
            <p className="text-xs text-[#BDD0E2]">{equipment.category}</p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-semibold text-white">${Number(equipment.daily_rate || 50)}/Day</p>
            {equipment.weekly_rate ? (
              <p className="text-xs text-[#86DAFF]">${Number(equipment.weekly_rate)}/Wk</p>
            ) : null}
          </div>
        </div>

        {equipment.description && (
          <p className="text-sm text-[#BDD0E2] mb-3 line-clamp-2">{equipment.description}</p>
        )}

        <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2] mb-4">
          <span className="flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5 text-[#38BDF8]" />
            {locationLabel}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
              equipment.available ? 'bg-[#5AA9FF]/15 text-[#5AA9FF]' : 'bg-[#EF4444]/15 text-[#EF4444]'
            }`}
          >
            {equipment.available ? 'Available' : 'Rented'}
          </span>
          {equipment.deposit_required > 0 && (
            <span className="text-[#93A9C0]">Deposit: ${Number(equipment.deposit_required)}</span>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => onRent(equipment)}
        disabled={!equipment.available}
        className="w-full min-h-[44px] bg-[#0C55C0] text-white font-semibold rounded-lg hover:bg-[#0C55C0] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {equipment.available ? 'Request Rental' : 'Not Available'}
      </button>
    </div>
  );
}

export default function MarketplacePage() {
  useEffect(() => { busEmit.sessionStart('commander-marketplace'); }, []);
  const router = useRouter();

  // Every open is counted (src/lib/commander/screenUsage.js VISIT_TRACKED_SCREENS),
  // so whether Marketplace is retired is decided on real visits. Best effort.
  const visitRecorded = useRef(false);
  useEffect(() => {
    if (visitRecorded.current || !getStaffSession()) return;
    visitRecorded.current = true;
    commanderFetch('/api/commander/usage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screen: '/commander/marketplace', visit: true }),
    }).catch(() => { /* a visit count is never worth breaking the screen for */ });
  }, []);
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [activeTab, setActiveTab] = useState('dealers'); // dealers | equipment | requests
  const [dealers, setDealers] = useState([]);
  const [equipment, setEquipment] = useState([]);
  const [categories, setCategories] = useState([]);
  const [myBookings, setMyBookings] = useState([]);
  const [myRentals, setMyRentals] = useState([]);

  const [dealersDisabled, setDealersDisabled] = useState(false);
  const [equipmentDisabled, setEquipmentDisabled] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);

  // Filter & sort state (MK-P1-2)
  const [searchTerm, setSearchTerm] = useState('');
  const [gameFilter, setGameFilter] = useState('all');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [dealerSort, setDealerSort] = useState('rating'); // rating | rate
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [maxDailyRate, setMaxDailyRate] = useState('');

  // Modals
  const [selectedDealer, setSelectedDealer] = useState(null);
  const [showBookModal, setShowBookModal] = useState(false);
  const [selectedEquipment, setSelectedEquipment] = useState(null);
  const [showRentModal, setShowRentModal] = useState(false);
  const [showListEquipmentModal, setShowListEquipmentModal] = useState(false);
  const [cancellingId, setCancellingId] = useState(null);

  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const fetchAll = useCallback(async (signal = null, silent = false) => {
    if (!venueId) return;
    if (!silent) setRefreshing(true);
    setLoadError(null);
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const opts = safeSignal ? { signal: safeSignal } : {};
      const [dealersRes, equipRes, bookingsRes, rentalsRes] = await Promise.all([
        commanderFetch('/api/commander/marketplace/dealers?limit=50', opts),
        commanderFetch('/api/commander/marketplace/equipment?limit=50', opts),
        commanderFetch(`/api/commander/marketplace/dealers?my_bookings=1&venue_id=${venueId}`, opts),
        commanderFetch(`/api/commander/marketplace/equipment?my_rentals=1&venue_id=${venueId}`, opts)
      ]);

      const [dealersJson, equipJson, bookingsJson, rentalsJson] = await Promise.all([
        readJson(dealersRes),
        readJson(equipRes),
        readJson(bookingsRes),
        readJson(rentalsRes)
      ]);

      if (!dealersRes.ok && !equipRes.ok) {
        setLoadError(extractApiError(dealersJson, 'Could Not Load Marketplace Listings.'));
        return;
      }

      if (dealersRes.ok && dealersJson?.success) {
        const d = apiData(dealersJson);
        setDealers(asArray(d.dealers));
        setDealersDisabled(Boolean(dealersJson.feature_disabled));
      }
      if (equipRes.ok && equipJson?.success) {
        const e = apiData(equipJson);
        setEquipment(asArray(e.equipment));
        setCategories(asArray(e.categories));
        setEquipmentDisabled(Boolean(equipJson.feature_disabled));
      }
      if (bookingsRes.ok && bookingsJson?.success) {
        setMyBookings(asArray(apiData(bookingsJson).bookings));
      }
      if (rentalsRes.ok && rentalsJson?.success) {
        setMyRentals(asArray(apiData(rentalsJson).rentals));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('Fetch marketplace failed:', err);
        setLoadError('Could Not Load Marketplace. Please Try Again.');
      }
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchAll(ctrl.signal, false);
    return () => ctrl.abort();
  }, [venueId, fetchAll]);

  useCommanderSync(venueId || '', () => fetchAll(null, true), { entities: ['marketplace'] });

  function handleCancelBooking(booking) {
    requestConfirm({
      title: 'Cancel Dealer Booking?',
      message: `Cancel Your Booking Request For ${booking.dealer_name || 'This Dealer'}?`,
      confirmLabel: 'Cancel Request',
      variant: 'danger',
      onConfirm: async () => {
        setCancellingId(`b-${booking.id}`);
        try {
          const res = await commanderFetch('/api/commander/marketplace/dealers', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking_id: booking.id, status: 'cancelled' })
          });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) {
            setToast({ type: 'error', text: extractApiError(json, `Cancellation Failed (${res.status})`) });
            return;
          }
          setMyBookings(prev => prev.map(b => b.id === booking.id ? { ...b, status: 'cancelled' } : b));
          setToast({ type: 'success', text: 'Dealer Booking Cancelled' });
          broadcastChange('marketplace');
        } catch {
          setToast({ type: 'error', text: 'Could Not Cancel Booking.' });
        } finally {
          setCancellingId(null);
        }
      }
    });
  }

  function handleCancelRental(order) {
    requestConfirm({
      title: 'Cancel Equipment Rental?',
      message: `Cancel Your Rental Request For ${order.equipment_name || 'This Equipment'}?`,
      confirmLabel: 'Cancel Request',
      variant: 'danger',
      onConfirm: async () => {
        setCancellingId(`r-${order.id}`);
        try {
          const res = await commanderFetch('/api/commander/marketplace/equipment', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ order_id: order.id, status: 'cancelled' })
          });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) {
            setToast({ type: 'error', text: extractApiError(json, `Cancellation Failed (${res.status})`) });
            return;
          }
          setMyRentals(prev => prev.map(r => r.id === order.id ? { ...r, status: 'cancelled' } : r));
          setToast({ type: 'success', text: 'Equipment Rental Cancelled' });
          broadcastChange('marketplace');
        } catch {
          setToast({ type: 'error', text: 'Could Not Cancel Rental.' });
        } finally {
          setCancellingId(null);
        }
      }
    });
  }

  const debouncedSearchTerm = useDebounce(searchTerm, 250);

  const filteredDealers = useMemo(() => {
    const q = debouncedSearchTerm.trim().toLowerCase();
    const list = dealers.filter(d => {
      if (verifiedOnly && !d.verified) return false;
      if (gameFilter !== 'all') {
        const games = asArray(d.games_offered).map(g => String(g).toLowerCase());
        if (!games.includes(gameFilter)) return false;
      }
      if (q) {
        const nameMatch = d.name?.toLowerCase().includes(q);
        const gameMatch = asArray(d.games_offered).some(g => String(g).toLowerCase().includes(q));
        const areaMatch = (Array.isArray(d.service_area) ? d.service_area.join(' ') : String(d.service_area || '')).toLowerCase().includes(q);
        if (!nameMatch && !gameMatch && !areaMatch) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (dealerSort === 'rate') {
        return (Number(a.hourly_rate) || 9999) - (Number(b.hourly_rate) || 9999);
      }
      return (Number(b.rating) || 0) - (Number(a.rating) || 0);
    });
  }, [dealers, debouncedSearchTerm, verifiedOnly, gameFilter, dealerSort]);

  const filteredEquipment = useMemo(() => {
    const q = debouncedSearchTerm.trim().toLowerCase();
    const maxRate = maxDailyRate ? Number(maxDailyRate) : null;
    return equipment.filter(e => {
      if (categoryFilter !== 'all' && e.category !== categoryFilter) return false;
      if (maxRate && Number(e.daily_rate || 0) > maxRate) return false;
      if (q) {
        const hay = `${e.name || ''} ${e.category || ''} ${e.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [equipment, debouncedSearchTerm, categoryFilter, maxDailyRate]);

  const activeRequestsCount = useMemo(() => {
    const activeB = myBookings.filter(b => b.status === 'requested' || b.status === 'confirmed').length;
    const activeR = myRentals.filter(r => r.status === 'requested' || r.status === 'confirmed').length;
    return activeB + activeR;
  }, [myBookings, myRentals]);

  if (!staff) {
    return (
      <CommanderLayout title="Marketplace | Commander" backHref="/commander/dashboard?card=reports">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Marketplace | Commander" backHref="/commander/dashboard?card=reports">
      <SEOHead
        title="Commander - Marketplace"
        description="Club Commander Freelance Dealer Booking And Poker Equipment Rental Marketplace."
        noindex={true}
      />

      <div className="cmd-page">
        <PageBar
          title="Dealer & Equipment Marketplace"
          summary="Book Verified Freelance Dealers, Rent Poker Equipment, Track Venue Orders, And List Spare Room Gear."
          steps={HELP_STEPS}
          status={`${dealers.length} Dealers | ${equipment.length} Listings | ${activeRequestsCount} Active Requests`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <button
            type="button"
            onClick={() => setShowListEquipmentModal(true)}
            className="min-h-[44px] px-4 rounded-lg bg-[#0C55C0] hover:bg-[#1981EC] text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            List Equipment
          </button>
          <button
            type="button"
            onClick={() => fetchAll(null, false)}
            disabled={refreshing}
            className="min-h-[44px] px-3.5 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#38BDF8] text-[#BDD0E2] hover:text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </PageBar>

        <p className="mx-4 mt-4 rounded-xl border border-[#445E77] bg-[#0A1829] px-4 py-3 text-sm text-[#BDD0E2]">
          Find Extra Dealer Coverage Or Rent Poker Equipment. Use My Bookings &amp; Rentals To Track Requests For Your Room.
        </p>

        {/* Tabs */}
        <div className="bg-[#0A1829] border-b border-[#2A4560]">
          <div role="group" aria-label="Marketplace Views" className="max-w-5xl mx-auto grid grid-cols-2 gap-1 px-4 sm:flex">
            <button
              type="button"
              aria-pressed={activeTab === 'dealers'}
              onClick={() => setActiveTab('dealers')}
              className={`min-w-0 min-h-[48px] justify-center px-4 py-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
                activeTab === 'dealers'
                  ? 'border-[#00D4FF] text-[#86DAFF]'
                  : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <Users className="w-4 h-4" />
              Dealers
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'equipment'}
              onClick={() => setActiveTab('equipment')}
              className={`min-w-0 min-h-[48px] justify-center px-4 py-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
                activeTab === 'equipment'
                  ? 'border-[#5AA9FF] text-[#5AA9FF]'
                  : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <Package className="w-4 h-4" />
              Equipment
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'requests'}
              onClick={() => setActiveTab('requests')}
              className={`col-span-2 min-w-0 min-h-[48px] justify-center px-4 py-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
                activeTab === 'requests'
                  ? 'border-[#38BDF8] text-white'
                  : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <ClipboardList className="w-4 h-4" />
              My Bookings & Rentals
              {activeRequestsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-[#0C55C0] text-white text-xs font-bold">
                  {activeRequestsCount}
                </span>
              )}
            </button>
          </div>
        </div>

        <main className="max-w-5xl mx-auto px-4 py-6 space-y-4">
          {activeTab !== 'requests' && (
            <div className="space-y-3">
              {/* Search */}
              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#93A9C0]" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={activeTab === 'dealers' ? 'Search Dealers, Games, Service Area...' : 'Search Equipment, Categories...'}
                  className="cmd-input w-full pl-10 text-sm"
                />
              </div>

              {/* Live Filter Chips (MK-P1-2) */}
              {activeTab === 'dealers' && (
                <div className="flex flex-wrap items-center gap-2">
                  {GAME_TYPES.map(gt => (
                    <button
                      key={gt.id}
                      type="button"
                      aria-pressed={gameFilter === gt.id}
                      onClick={() => setGameFilter(gt.id)}
                      className={`min-h-[44px] px-3.5 rounded-lg border text-xs font-semibold transition-colors ${
                        gameFilter === gt.id
                          ? 'bg-[#0C55C0] border-[#38BDF8] text-white'
                          : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                      }`}
                    >
                      {gt.label}
                    </button>
                  ))}

                  <button
                    type="button"
                    aria-pressed={verifiedOnly}
                    onClick={() => setVerifiedOnly(prev => !prev)}
                    className={`min-h-[44px] px-3.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                      verifiedOnly
                        ? 'bg-[#5AA9FF]/20 border-[#5AA9FF] text-[#5AA9FF]'
                        : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                    }`}
                  >
                    <ShieldCheck className="w-4 h-4" />
                    Verified Only
                  </button>

                  <select
                    aria-label="Sort Dealers"
                    value={dealerSort}
                    onChange={(e) => setDealerSort(e.target.value)}
                    className="min-h-[44px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-xs font-semibold text-white ml-auto"
                  >
                    <option value="rating">Sort: Top Rated</option>
                    <option value="rate">Sort: Lowest Hourly Rate</option>
                  </select>
                </div>
              )}

              {activeTab === 'equipment' && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={categoryFilter === 'all'}
                    onClick={() => setCategoryFilter('all')}
                    className={`min-h-[44px] px-3.5 rounded-lg border text-xs font-semibold transition-colors ${
                      categoryFilter === 'all'
                        ? 'bg-[#0C55C0] border-[#5AA9FF] text-white'
                        : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                    }`}
                  >
                    All Categories
                  </button>
                  {categories.map(cat => (
                    <button
                      key={cat}
                      type="button"
                      aria-pressed={categoryFilter === cat}
                      onClick={() => setCategoryFilter(cat)}
                      className={`min-h-[44px] px-3.5 rounded-lg border text-xs font-semibold transition-colors ${
                        categoryFilter === cat
                          ? 'bg-[#0C55C0] border-[#5AA9FF] text-white'
                          : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}

                  <select
                    aria-label="Filter By Max Daily Rate"
                    value={maxDailyRate}
                    onChange={(e) => setMaxDailyRate(e.target.value)}
                    className="min-h-[44px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-xs font-semibold text-white ml-auto"
                  >
                    {MAX_RATE_OPTIONS.map(opt => (
                      <option key={opt.value || 'any'} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {initialLoading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchAll(null, false)} />
          ) : activeTab === 'dealers' ? (
            dealersDisabled ? (
              <div className="cmd-panel p-8 text-center border border-[#2A4560]">
                <AlertTriangle className="w-10 h-10 text-[#38BDF8] mx-auto mb-3" />
                <p className="text-white font-semibold">Dealer Marketplace Not Yet Provisioned</p>
                <p className="text-sm text-[#93A9C0] mt-1">
                  This Venue Environment Does Not Have Freelance Dealer Marketplace Tables Enabled Yet.
                </p>
              </div>
            ) : filteredDealers.length === 0 ? (
              <div className="cmd-panel p-8 text-center border border-[#2A4560]">
                <Users className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                <p className="text-[#BDD0E2] font-semibold">
                  {searchTerm || gameFilter !== 'all' || verifiedOnly ? 'No Dealers Match' : 'No Freelance Dealers Listed Yet'}
                </p>
                <p className="text-sm text-[#93A9C0] mt-1">
                  {searchTerm || gameFilter !== 'all' || verifiedOnly
                    ? 'Try Clearing Your Search Or Filter Chips.'
                    : 'Dealer Listings Are Not Open Yet, So There Is Nobody To Book. Equipment Listings Work Today.'}
                </p>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {filteredDealers.map((dealer) => (
                  <DealerCard
                    key={dealer.id}
                    dealer={dealer}
                    onBook={(d) => { setSelectedDealer(d); setShowBookModal(true); }}
                  />
                ))}
              </div>
            )
          ) : activeTab === 'equipment' ? (
            equipmentDisabled ? (
              <div className="cmd-panel p-8 text-center border border-[#2A4560]">
                <AlertTriangle className="w-10 h-10 text-[#38BDF8] mx-auto mb-3" />
                <p className="text-white font-semibold">Equipment Marketplace Not Yet Provisioned</p>
                <p className="text-sm text-[#93A9C0] mt-1">
                  This Venue Environment Does Not Have Equipment Rental Tables Enabled Yet.
                </p>
              </div>
            ) : filteredEquipment.length === 0 ? (
              <div className="cmd-panel p-8 text-center border border-[#2A4560]">
                <Package className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                <p className="text-[#BDD0E2] font-semibold">
                  {searchTerm || categoryFilter !== 'all' || maxDailyRate ? 'No Equipment Matches' : 'No Equipment Listed Yet'}
                </p>
                <p className="text-sm text-[#93A9C0] mt-1">
                  {searchTerm || categoryFilter !== 'all' || maxDailyRate
                    ? 'Try Clearing Your Search Or Category Filters.'
                    : 'No Room Has Listed Gear Yet. Use List Equipment Above To Offer Your Spare Tables, Chips, Or Cards To Other Rooms.'}
                </p>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {filteredEquipment.map((item) => (
                  <EquipmentCard
                    key={item.id}
                    equipment={item}
                    onRent={(eq) => { setSelectedEquipment(eq); setShowRentModal(true); }}
                  />
                ))}
              </div>
            )
          ) : (
            /* ─── MY BOOKINGS & RENTALS TAB (MK-P1-1) ─── */
            <div className="space-y-6">
              {/* Dealer Bookings */}
              <section className="space-y-3">
                <h2 className="text-sm font-bold text-[#BDD0E2] uppercase tracking-wide flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#00D4FF]" />
                  Dealer Booking Requests ({myBookings.length})
                </h2>
                {myBookings.length === 0 ? (
                  <div className="cmd-panel p-6 text-center border border-[#2A4560]">
                    <p className="text-sm text-[#93A9C0]">No Dealer Bookings Requested Yet.</p>
                  </div>
                ) : (
                  <div className="cmd-panel border border-[#2A4560] divide-y divide-[#2A4560]">
                    {myBookings.map(booking => {
                      const canCancel = booking.status === 'requested' || booking.status === 'confirmed';
                      return (
                        <div key={booking.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="font-semibold text-white">{booking.dealer_name || 'Freelance Dealer'}</p>
                              <span
                                className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${
                                  booking.status === 'cancelled'
                                    ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                    : booking.status === 'confirmed' || booking.status === 'completed'
                                      ? 'bg-[#5AA9FF]/15 text-[#5AA9FF]'
                                      : 'bg-[#38BDF8]/15 text-[#38BDF8]'
                                }`}
                              >
                                {booking.status || 'Requested'}
                              </span>
                            </div>
                            <p className="text-xs text-[#BDD0E2] mt-1">
                              Date: {booking.requested_date || 'TBD'} • {booking.hours || 1} Hr{booking.hours > 1 ? 's' : ''}
                              {booking.total != null ? ` • Est. $${Number(booking.total).toLocaleString()}` : ''}
                            </p>
                            {booking.notes && (
                              <p className="text-xs text-[#93A9C0] mt-1">{booking.notes}</p>
                            )}
                          </div>
                          {canCancel && (
                            <button
                              type="button"
                              disabled={cancellingId === `b-${booking.id}`}
                              onClick={() => handleCancelBooking(booking)}
                              className="min-h-[44px] px-3.5 rounded-lg bg-[#EF4444]/15 hover:bg-[#EF4444]/25 text-[#EF4444] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                            >
                              {cancellingId === `b-${booking.id}` ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <XCircle className="w-4 h-4" />
                              )}
                              Cancel Request
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Equipment Rental Orders */}
              <section className="space-y-3">
                <h2 className="text-sm font-bold text-[#BDD0E2] uppercase tracking-wide flex items-center gap-2">
                  <Package className="w-4 h-4 text-[#5AA9FF]" />
                  Equipment Rental Orders ({myRentals.length})
                </h2>
                {myRentals.length === 0 ? (
                  <div className="cmd-panel p-6 text-center border border-[#2A4560]">
                    <p className="text-sm text-[#93A9C0]">No Equipment Rentals Requested Yet.</p>
                  </div>
                ) : (
                  <div className="cmd-panel border border-[#2A4560] divide-y divide-[#2A4560]">
                    {myRentals.map(order => {
                      const canCancel = order.status === 'requested' || order.status === 'confirmed';
                      return (
                        <div key={order.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="font-semibold text-white">{order.equipment_name || 'Equipment Rental'}</p>
                              <span
                                className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${
                                  order.status === 'cancelled'
                                    ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                    : order.status === 'confirmed' || order.status === 'completed'
                                      ? 'bg-[#5AA9FF]/15 text-[#5AA9FF]'
                                      : 'bg-[#38BDF8]/15 text-[#38BDF8]'
                                }`}
                              >
                                {order.status || 'Requested'}
                              </span>
                            </div>
                            <p className="text-xs text-[#BDD0E2] mt-1">
                              {order.start_date} To {order.end_date}
                              {order.total != null ? ` • Est. $${Number(order.total).toLocaleString()}` : ''}
                              {order.deposit > 0 ? ` • Deposit $${Number(order.deposit).toLocaleString()}` : ''}
                            </p>
                            {order.notes && (
                              <p className="text-xs text-[#93A9C0] mt-1">{order.notes}</p>
                            )}
                          </div>
                          {canCancel && (
                            <button
                              type="button"
                              disabled={cancellingId === `r-${order.id}`}
                              onClick={() => handleCancelRental(order)}
                              className="min-h-[44px] px-3.5 rounded-lg bg-[#EF4444]/15 hover:bg-[#EF4444]/25 text-[#EF4444] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                            >
                              {cancellingId === `r-${order.id}` ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <XCircle className="w-4 h-4" />
                              )}
                              Cancel Request
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      <BookDealerModal
        isOpen={showBookModal}
        onClose={() => { setShowBookModal(false); setSelectedDealer(null); }}
        dealer={selectedDealer}
        venueId={venueId}
        onSuccess={() => {
          broadcastChange('marketplace');
          fetchAll(null, true);
        }}
      />

      <RentEquipmentModal
        isOpen={showRentModal}
        onClose={() => { setShowRentModal(false); setSelectedEquipment(null); }}
        equipment={selectedEquipment}
        venueId={venueId}
        onSuccess={() => {
          broadcastChange('marketplace');
          fetchAll(null, true);
        }}
      />

      <ListEquipmentModal
        isOpen={showListEquipmentModal}
        onClose={() => setShowListEquipmentModal(false)}
        onSuccess={() => {
          setToast({ type: 'success', text: 'Equipment Listed In Marketplace' });
          broadcastChange('marketplace');
          fetchAll(null, true);
        }}
      />

      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-5 py-3 rounded-xl text-white text-sm font-semibold shadow-xl flex items-center gap-2 max-w-sm ${
            toast.type === 'success' ? 'bg-[#0C55C0]' : 'bg-[#EF4444]'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="ml-2 p-1 text-white/90 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
