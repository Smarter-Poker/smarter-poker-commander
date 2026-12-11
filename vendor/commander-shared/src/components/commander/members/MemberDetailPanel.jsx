/**
 * Member Detail Panel — Full member profile view with PIN-protected edit
 * NO EMOJIS (per /no-emoji-commander)
 * 
 * Features:
 * - Full profile display (name, email, phone, address, DOB, ID)
 * - Expanded edit form with all fields
 * - PIN-protected save (floor, manager, dualrate, owner)
 * - Audit trail: last_edited_by + last_edited_at
 * - Bottom section: Club Status, Available Time, Comps Available
 */
import { useState, useRef, useEffect } from 'react';
import {
    X, User, Mail, Phone, MapPin, Calendar, CreditCard,
    Clock, FileText, Edit2, Shield, Printer,
    DollarSign, AlertTriangle, Lock
} from 'lucide-react';
import MemberCard from './MemberCard';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { legibleText } from '../../../lib/commander/sdBlue';

const TIER_COLORS = { daily: '#2D53D3', weekly: '#2D53D3', monthly: '#2D53D3', yearly: '#2D53D3' };
const TIER_LABELS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
const STATUS_COLORS = { active: '#2D53D3', suspended: '#EF4444', expired: '#9FB3C8', banned: '#DC2626' };

const US_STATES = [
    'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
    'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
    'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
    'VA', 'WA', 'WV', 'WI', 'WY', 'DC'
];

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function apiData(json) {
    return isPlainObject(json) && isPlainObject(json.data) ? json.data : {};
}

function extractError(json, fallback) {
    if (!isPlainObject(json)) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (isPlainObject(json.error) && typeof json.error.message === 'string' && json.error.message.trim()) {
        return json.error.message.trim();
    }
    if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
    return fallback;
}

function sanitizeDateField(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function sanitizeOptionalText(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function toDateInputValue(value) {
    if (!value) return '';
    const str = String(value).trim();
    if (!str) return '';
    const dateOnly = str.match(/^(\d{4}-\d{2}-\d{2})/);
    if (dateOnly) return dateOnly[1];
    const parsed = new Date(str);
    if (Number.isNaN(parsed.getTime())) return '';
    const yyyy = parsed.getUTCFullYear();
    const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(parsed.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function formatDateOfBirth(value) {
    if (!value) return 'No DOB On File';
    const str = String(value).trim();
    if (!str) return 'No DOB On File';
    const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const parsed = dateOnly
        ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
        : new Date(str);
    if (Number.isNaN(parsed.getTime())) return 'No DOB On File';
    return parsed.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

// Defined at module scope so React never remounts inputs on every keystroke
function Field({ label, children }) {
    return (
        <div>
            <label className="block text-xs text-[#BDD0E2] mb-1 font-medium">{label}</label>
            {children}
        </div>
    );
}

export default function MemberDetailPanel({ member, venueName, onClose, onUpdate }) {
    const [fullMember, setFullMember] = useState(member || null);
    const [detailLoaded, setDetailLoaded] = useState(false);
    const [editing, setEditing] = useState(false);
    const [editForm, setEditForm] = useState({});
    const [saving, setSaving] = useState(false);
    const [showCard, setShowCard] = useState(false);

    // PIN verification
    const [showPinModal, setShowPinModal] = useState(false);
    const [pinValue, setPinValue] = useState('');
    const [pinError, setPinError] = useState('');
    const [pinLoading, setPinLoading] = useState(false);
    const pinInputRef = useRef(null);

    // Hydrate full member detail (list endpoint strips date_of_birth and id_number)
    useEffect(() => {
        setFullMember(member || null);
        setDetailLoaded(false);
        setEditing(false);
        if (!member?.id) return;

        const controller = new AbortController();
        let active = true;
        commanderFetch(`/api/commander/members/${encodeURIComponent(member.id)}`, { signal: controller.signal })
            .then(async (res) => {
                const json = await res.json().catch(() => null);
                if (!active || !res.ok || !json?.success) return;
                const detailed = apiData(json).member;
                if (detailed) {
                    setFullMember(prev => (prev ? { ...prev, ...detailed } : detailed));
                    setDetailLoaded(true);
                }
            })
            .catch((err) => {
                if (err?.name !== 'AbortError') {
                    console.warn('Member detail fetch error:', err?.message || err);
                }
            });

        return () => {
            active = false;
            controller.abort();
        };
    }, [member]);

    if (!member) return null;

    const activeMember = fullMember || member;
    const qrPayload = activeMember.qr_code || activeMember.member_number || '';
    const qrCodeUrl = qrPayload
        ? `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrPayload)}&bgcolor=ffffff&color=000000`
        : '';

    const startEdit = () => {
        const addr = activeMember.address || {};
        setEditForm({
            first_name: activeMember.first_name || '',
            last_name: activeMember.last_name || '',
            email: activeMember.email || '',
            phone: activeMember.phone || '',
            date_of_birth: toDateInputValue(activeMember.date_of_birth),
            id_type: activeMember.id_type || 'drivers_license',
            id_number: activeMember.id_number || '',
            id_state: activeMember.id_state || '',
            id_expiry: toDateInputValue(activeMember.id_expiry),
            address_street: addr.street || '',
            address_city: addr.city || '',
            address_state: addr.state || '',
            address_zip: addr.zip || '',
            membership_tier: activeMember.membership_tier || 'daily',
            membership_status: activeMember.membership_status || 'active',
            notes: activeMember.notes || '',
        });
        setEditing(true);
    };

    // Trigger save flow - show PIN modal
    const requestSave = () => {
        setPinValue('');
        setPinError('');
        setShowPinModal(true);
        setTimeout(() => pinInputRef.current?.focus(), 100);
    };

    // Verify PIN and save
    const verifyPinAndSave = async () => {
        if (!pinValue || pinValue.length < 4) {
            setPinError('Enter Your PIN');
            return;
        }
        setPinLoading(true);
        setSaving(true);
        setPinError('');

        try {
            const venueId = activeMember.venue_id || getVenueId();

            const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
                method: 'POST',
                body: JSON.stringify({ venue_id: venueId, pin_code: pinValue }),
            });
            const pinJson = await pinRes.json().catch(() => null);

            if (!pinRes.ok || !pinJson?.success) {
                setPinError(extractError(pinJson, `PIN Verification Failed (${pinRes.status})`));
                return;
            }

            const pinData = apiData(pinJson);
            if (!pinData.valid) {
                setPinError(extractError(pinJson, 'Invalid PIN'));
                return;
            }

            // Check role - only floor, manager, dualrate, owner allowed
            const staffRole = pinData.staff?.role;
            const allowedRoles = ['floor', 'manager', 'dualrate', 'owner'];
            if (!allowedRoles.includes(staffRole)) {
                setPinError('Insufficient Permissions - Floor Manager Or Above Required');
                return;
            }

            const editorName = pinData.staff?.display_name || 'Staff';
            const editorStaffId = pinData.staff?.id;

            // Build sanitized update payload (Postgres DATE columns reject empty strings)
            const dobValue = sanitizeDateField(editForm.date_of_birth);
            const idExpiryValue = sanitizeDateField(editForm.id_expiry);
            const idNumberValue = sanitizeOptionalText(editForm.id_number);

            const payload = {
                first_name: (editForm.first_name || '').trim(),
                last_name: (editForm.last_name || '').trim(),
                email: sanitizeOptionalText(editForm.email),
                phone: sanitizeOptionalText(editForm.phone),
                id_type: editForm.id_type || 'drivers_license',
                id_state: sanitizeOptionalText(editForm.id_state),
                membership_tier: editForm.membership_tier || 'daily',
                membership_status: editForm.membership_status || 'active',
                notes: sanitizeOptionalText(editForm.notes),
                address: {
                    street: (editForm.address_street || '').trim(),
                    city: (editForm.address_city || '').trim(),
                    state: editForm.address_state || '',
                    zip: (editForm.address_zip || '').trim(),
                },
                last_edited_by: editorName,
                last_edited_by_staff_id: editorStaffId,
                last_edited_at: new Date().toISOString(),
            };

            // Only include DOB / ID fields when loaded or explicitly entered so an
            // unhydrated list row can never accidentally wipe stored PII.
            if (dobValue !== null || detailLoaded || activeMember.date_of_birth !== undefined) {
                payload.date_of_birth = dobValue;
            }
            if (idExpiryValue !== null || detailLoaded || activeMember.id_expiry !== undefined) {
                payload.id_expiry = idExpiryValue;
            }
            if (idNumberValue !== null || detailLoaded || activeMember.id_number !== undefined) {
                payload.id_number = idNumberValue;
            }

            const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(activeMember.id)}`, {
                method: 'PUT',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => null);

            if (!res.ok || !data?.success) {
                setPinError(extractError(data, `Failed To Update Member (${res.status})`));
                return;
            }

            const updated = apiData(data).member;
            if (updated) {
                setFullMember(updated);
                if (onUpdate) onUpdate(updated);
            }
            setEditing(false);
            setShowPinModal(false);
        } catch (err) {
            console.warn('Update error:', err);
            setPinError(err?.message || 'Unable To Save Changes. Please Try Again.');
        } finally {
            setPinLoading(false);
            setSaving(false);
        }
    };

    const formatTime = (minutes) => {
        if (!minutes && minutes !== 0) return '--';
        const h = Math.floor(minutes / 60);
        const m = minutes % 60;
        return h > 0 ? `${h}h ${m}m` : `${m}m`;
    };

    const formatCurrency = (amount) => {
        if (!amount && amount !== 0) return '$0.00';
        return `$${Number(amount).toFixed(2)}`;
    };

    const addr = activeMember.address || {};
    const fullAddress = [addr.street, addr.city, addr.state, addr.zip].filter(Boolean).join(', ');

    const inputClass = "w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#2D53D3] focus:outline-none";
    const selectClass = inputClass;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-black/60" onClick={onClose} />
            <div className="relative bg-[#0A1829] rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto border border-[#445E77] shadow-2xl">
                {/* Header */}
                <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
                    <h2 className="text-lg font-bold text-[#F2F7FF]">Member Profile</h2>
                    <div className="flex items-center gap-2">
                        {!editing && <button onClick={startEdit} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#132A42] hover:bg-[#1B3753] rounded-lg text-sm text-[#BDD0E2] transition-colors"><Edit2 className="w-3.5 h-3.5" /> Edit</button>}
                        <button onClick={onClose} className="p-2 hover:bg-[#132A42] rounded-lg"><X className="w-5 h-5 text-[#BDD0E2]" /></button>
                    </div>
                </div>

                <div className="p-4 space-y-4">
                    {/* Profile Header */}
                    <div className="text-center">
                        <div className="w-20 h-20 bg-[#132A42] rounded-full flex items-center justify-center mx-auto mb-3 overflow-hidden">
                            {activeMember.photo_url ? <img src={activeMember.photo_url} alt="" className="w-20 h-20 rounded-full object-cover" /> : <User className="w-10 h-10 text-[#BDD0E2]" />}
                        </div>
                        <h3 className="text-xl font-bold text-[#F2F7FF]">{activeMember.first_name} {activeMember.last_name}</h3>
                        <p className="text-sm font-mono text-[#F2F7FF]">{activeMember.member_number}</p>
                        <div className="flex items-center justify-center gap-2 mt-2">
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: (TIER_COLORS[activeMember.membership_tier] || '#BDD0E2') + '20', color: legibleText(TIER_COLORS[activeMember.membership_tier] || '#BDD0E2') }}>{(TIER_LABELS[activeMember.membership_tier] || activeMember.membership_tier || '-').toUpperCase()}</span>
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: (STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') + '20', color: legibleText(STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') }}>{activeMember.membership_status?.toUpperCase()}</span>
                        </div>
                    </div>

                    {/* Stats */}
                    <div className="grid grid-cols-3 gap-2">
                        <div className="bg-[#040D18] rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-[#F2F7FF]">{activeMember.total_visits || 0}</div>
                            <div className="text-xs text-[#9FB3C8]">Visits</div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-[#F2F7FF]">{Number(activeMember.total_hours_played || 0).toFixed(0)}h</div>
                            <div className="text-xs text-[#9FB3C8]">Hours</div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-[#F2F7FF]">{activeMember.last_visit ? new Date(activeMember.last_visit).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '--'}</div>
                            <div className="text-xs text-[#9FB3C8]">Last Visit</div>
                        </div>
                    </div>

                    {/* Edit Mode */}
                    {editing ? (
                        <div className="space-y-4">
                            {/* Personal Info Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Personal Information</h4>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="First Name">
                                        <input type="text" value={editForm.first_name} onChange={e => setEditForm(p => ({ ...p, first_name: e.target.value }))} className={inputClass} />
                                    </Field>
                                    <Field label="Last Name">
                                        <input type="text" value={editForm.last_name} onChange={e => setEditForm(p => ({ ...p, last_name: e.target.value }))} className={inputClass} />
                                    </Field>
                                </div>
                                <Field label="Date Of Birth">
                                    <input type="date" value={editForm.date_of_birth} onChange={e => setEditForm(p => ({ ...p, date_of_birth: e.target.value }))} className={inputClass} />
                                </Field>
                            </div>

                            {/* Contact Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Contact</h4>
                                <Field label="Email">
                                    <input type="email" value={editForm.email} onChange={e => setEditForm(p => ({ ...p, email: e.target.value }))} className={inputClass} placeholder="email@example.com" />
                                </Field>
                                <Field label="Phone">
                                    <input type="tel" value={editForm.phone} onChange={e => setEditForm(p => ({ ...p, phone: e.target.value }))} className={inputClass} placeholder="(555) 555-5555" />
                                </Field>
                            </div>

                            {/* Address Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Address</h4>
                                <Field label="Street">
                                    <input type="text" value={editForm.address_street} onChange={e => setEditForm(p => ({ ...p, address_street: e.target.value }))} className={inputClass} placeholder="123 Main St" />
                                </Field>
                                <div className="grid grid-cols-6 gap-3">
                                    <div className="col-span-3">
                                        <Field label="City">
                                            <input type="text" value={editForm.address_city} onChange={e => setEditForm(p => ({ ...p, address_city: e.target.value }))} className={inputClass} />
                                        </Field>
                                    </div>
                                    <div className="col-span-1">
                                        <Field label="State">
                                            <select value={editForm.address_state} onChange={e => setEditForm(p => ({ ...p, address_state: e.target.value }))} className={selectClass}>
                                                <option value="">--</option>
                                                {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                            </select>
                                        </Field>
                                    </div>
                                    <div className="col-span-2">
                                        <Field label="ZIP">
                                            <input type="text" value={editForm.address_zip} onChange={e => setEditForm(p => ({ ...p, address_zip: e.target.value }))} className={inputClass} placeholder="75001" />
                                        </Field>
                                    </div>
                                </div>
                            </div>

                            {/* ID Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">ID Information</h4>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="ID Type">
                                        <select value={editForm.id_type} onChange={e => setEditForm(p => ({ ...p, id_type: e.target.value }))} className={selectClass}>
                                            <option value="drivers_license">Driver's License</option>
                                            <option value="state_id">State ID</option>
                                            <option value="passport">Passport</option>
                                            <option value="military_id">Military ID</option>
                                        </select>
                                    </Field>
                                    <Field label="ID Number">
                                        <input type="text" value={editForm.id_number} onChange={e => setEditForm(p => ({ ...p, id_number: e.target.value }))} className={inputClass} />
                                    </Field>
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="Issuing State">
                                        <select value={editForm.id_state} onChange={e => setEditForm(p => ({ ...p, id_state: e.target.value }))} className={selectClass}>
                                            <option value="">--</option>
                                            {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                        </select>
                                    </Field>
                                    <Field label="Expiry">
                                        <input type="date" value={editForm.id_expiry} onChange={e => setEditForm(p => ({ ...p, id_expiry: e.target.value }))} className={inputClass} />
                                    </Field>
                                </div>
                            </div>

                            {/* Membership Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Membership</h4>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="Tier">
                                        <select value={editForm.membership_tier} onChange={e => setEditForm(p => ({ ...p, membership_tier: e.target.value }))} className={selectClass}>
                                            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option>
                                        </select>
                                    </Field>
                                    <Field label="Status">
                                        <select value={editForm.membership_status} onChange={e => setEditForm(p => ({ ...p, membership_status: e.target.value }))} className={selectClass}>
                                            <option value="active">Active</option><option value="suspended">Suspended</option><option value="expired">Expired</option><option value="banned">Banned</option>
                                        </select>
                                    </Field>
                                </div>
                            </div>

                            {/* Notes */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Notes</h4>
                                <textarea value={editForm.notes} onChange={e => setEditForm(p => ({ ...p, notes: e.target.value }))} className={inputClass + " resize-none"} rows={3} placeholder="Internal Notes About This Member..." />
                            </div>

                            {/* Save / Cancel */}
                            <div className="flex gap-2">
                                <button onClick={() => setEditing(false)} className="flex-1 py-2.5 bg-[#132A42] text-[#BDD0E2] rounded-lg text-sm font-medium hover:bg-[#1B3753] transition-colors">Cancel</button>
                                <button onClick={requestSave} disabled={saving} className="flex-1 py-2.5 bg-[#0C55C0] text-white rounded-lg text-sm font-medium flex items-center justify-center gap-2 hover:bg-[#0A4AA8] transition-colors">
                                    <Lock className="w-3.5 h-3.5" /> Save With PIN
                                </button>
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* Contact Info */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-2.5 text-sm">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-2">Contact Information</h4>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Mail className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{activeMember.email || 'No Email On File'}</span></div>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Phone className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{activeMember.phone || 'No Phone On File'}</span></div>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><MapPin className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{fullAddress || 'No Address On File'}</span></div>
                            </div>

                            {/* Personal Info */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-2.5 text-sm">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-2">Personal Details</h4>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Calendar className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{formatDateOfBirth(activeMember.date_of_birth)}</span></div>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><CreditCard className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{activeMember.id_number ? `${(activeMember.id_type || 'ID').replace('_', ' ')} - ${activeMember.id_number}${activeMember.id_state ? ` (${activeMember.id_state})` : ''}` : 'No ID On File'}</span></div>
                                {activeMember.notes && <div className="flex items-start gap-3 text-[#BDD0E2]"><FileText className="w-4 h-4 flex-shrink-0 mt-0.5" /><span className="text-[#F2F7FF]">{activeMember.notes}</span></div>}
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Clock className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">Joined {activeMember.created_at ? new Date(activeMember.created_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '--'}</span></div>
                            </div>

                            {/* ── BOTTOM SECTION: Club Status, Time, Comps ── */}
                            <div className="bg-[#040D18] rounded-xl p-4">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-3">Account Status</h4>
                                <div className="grid grid-cols-3 gap-2">
                                    {/* Club Status */}
                                    <button
                                        onClick={() => window.location.href = `/commander/cashier?action=membership&member=${encodeURIComponent((activeMember.first_name + ' ' + activeMember.last_name).trim())}&member_id=${activeMember.id}`}
                                        className="bg-[#0A1829] rounded-lg p-3 text-center border border-[#445E77] hover:bg-[#132A42]/50 transition-colors cursor-pointer block w-full"
                                    >
                                        <div className="w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center"
                                            style={{ backgroundColor: (STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') + '20' }}>
                                            <Shield className="w-4 h-4" style={{ color: legibleText(STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') }} />
                                        </div>
                                        <div className="text-sm font-bold capitalize" style={{ color: legibleText(STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') }}>
                                            {activeMember.membership_status || 'Unknown'}
                                        </div>
                                        <div className={`text-[10px] mt-0.5 ${activeMember.membership_expires && new Date(activeMember.membership_expires) < new Date() ? 'text-[#EF4444] font-bold' : 'text-[#9FB3C8]'}`}>
                                            {activeMember.membership_expires ? `Expires ${new Date(activeMember.membership_expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Club Status'}
                                        </div>
                                    </button>

                                    {/* Available Time */}
                                    <button
                                        onClick={() => window.location.href = `/commander/cashier?action=addtime&member=${encodeURIComponent((activeMember.first_name + ' ' + activeMember.last_name).trim())}&member_id=${activeMember.id}`}
                                        className="bg-[#0A1829] rounded-lg p-3 text-center border border-[#445E77] hover:bg-[#132A42]/50 transition-colors cursor-pointer block w-full"
                                    >
                                        <div className="w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center bg-[#2D53D3]/20">
                                            <Clock className="w-4 h-4 text-[#F2F7FF]" />
                                        </div>
                                        <div className="text-sm font-bold text-[#F2F7FF]">
                                            {formatTime(activeMember.time_balance_minutes)}
                                        </div>
                                        <div className="text-[10px] text-[#9FB3C8] mt-0.5">Available Time</div>
                                    </button>

                                    {/* Comps Available */}
                                    <button
                                        onClick={() => window.location.href = `/commander/comps?member=${encodeURIComponent((activeMember.first_name + ' ' + activeMember.last_name).trim())}&member_id=${activeMember.id}`}
                                        className="bg-[#0A1829] rounded-lg p-3 text-center border border-[#445E77] hover:bg-[#132A42]/50 transition-colors cursor-pointer block w-full"
                                    >
                                        <div className="w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center bg-[#0C55C0]/20">
                                            <DollarSign className="w-4 h-4 text-[#F2F7FF]" />
                                        </div>
                                        <div className="text-sm font-bold text-[#F2F7FF]">
                                            {formatCurrency(activeMember.comp_balance)}
                                        </div>
                                        <div className="text-[10px] text-[#9FB3C8] mt-0.5">Comps Available</div>
                                    </button>
                                </div>
                            </div>

                            {/* Audit Trail */}
                            {activeMember.last_edited_by && (
                                <div className="text-xs text-[#9FB3C8] text-center px-4">
                                    Last Edited By <span className="text-[#BDD0E2] font-medium">{activeMember.last_edited_by}</span>
                                    {activeMember.last_edited_at && <> On {new Date(activeMember.last_edited_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} At {new Date(activeMember.last_edited_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</>}
                                </div>
                            )}

                            {/* Card Preview */}
                            {showCard ? (
                                <div className="flex flex-col items-center">
                                    <MemberCard member={activeMember} venueName={venueName} qrCodeUrl={qrCodeUrl} />
                                    <button onClick={() => setShowCard(false)} className="mt-2 text-sm text-[#BDD0E2]">Hide Card</button>
                                </div>
                            ) : (
                                <button onClick={() => setShowCard(true)} className="w-full py-2.5 bg-[#132A42] text-[#F2F7FF] rounded-lg text-sm font-medium flex items-center justify-center gap-2 hover:bg-[#1B3753] transition-colors">
                                    <Printer className="w-4 h-4" /> Show / Print Card
                                </button>
                            )}
                        </>
                    )}
                </div>
            </div>

            {/* PIN Verification Modal */}
            {showPinModal && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center">
                    <div className="absolute inset-0 bg-black/70" onClick={() => setShowPinModal(false)} />
                    <div className="relative bg-[#0A1829] rounded-xl w-full max-w-xs p-6 border border-[#445E77] shadow-2xl text-center">
                        <div className="w-14 h-14 bg-[#0C55C0]/20 rounded-full flex items-center justify-center mx-auto mb-4">
                            <Lock className="w-7 h-7 text-[#F2F7FF]" />
                        </div>
                        <h3 className="text-lg font-bold text-[#F2F7FF] mb-1">Manager PIN Required</h3>
                        <p className="text-xs text-[#9FB3C8] mb-4">Floor Manager Or Above To Save Changes</p>

                        <input
                            ref={pinInputRef}
                            type="password"
                            inputMode="numeric"
                            maxLength={6}
                            value={pinValue}
                            onChange={e => { setPinValue(e.target.value.replace(/\D/g, '')); setPinError(''); }}
                            onKeyDown={e => { if (e.key === 'Enter') verifyPinAndSave(); }}
                            placeholder="Enter PIN"
                            className="w-full px-4 py-3 bg-[#040D18] border-2 border-[#445E77] rounded-xl text-center text-2xl font-mono text-[#F2F7FF] tracking-[0.5em] focus:border-[#2D53D3] focus:outline-none mb-3"
                        />

                        {pinError && (
                            <div className="flex items-center justify-center gap-1.5 text-xs text-[#EF4444] mb-3">
                                <AlertTriangle className="w-3.5 h-3.5" /> {pinError}
                            </div>
                        )}

                        <div className="flex gap-2">
                            <button onClick={() => setShowPinModal(false)} className="flex-1 py-2.5 bg-[#132A42] text-[#BDD0E2] rounded-lg text-sm font-medium">Cancel</button>
                            <button onClick={verifyPinAndSave} disabled={pinLoading} className="flex-1 py-2.5 bg-[#0C55C0] text-white rounded-lg text-sm font-medium">
                                {pinLoading ? 'Verifying...' : 'Confirm'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
