import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import PromotionEditor from './PromotionEditor';
import PromotionBuilder from './PromotionBuilder';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  isConcurrentModificationResponse,
  concurrentModificationMessage,
} from '../../../lib/commander/optimisticConcurrencyClient';

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

export default function PromotionEditorModal({
  venueId,
  showCreateModal,
  setShowCreateModal,
  useWizard,
  setUseWizard,
  showEditModal,
  setShowEditModal,
  editingPromo,
  setEditingPromo,
  setToast,
  fetchPromotions,
  requestConfirm,
}) {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const runGuarded = async (fn) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await fn();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      {/* Create Promotion Modal (Wizard or Full Editor) */}
      {showCreateModal && (
        useWizard ? (
          <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
            <div className="cmd-panel w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-[#F2F7FF]">Promotion Wizard</h3>
                <button
                  type="button"
                  aria-label="Close Promotion Wizard"
                  disabled={saving}
                  onClick={() => { setUseWizard(false); setShowCreateModal(false); }}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg disabled:opacity-50"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>
              <PromotionBuilder
                venueId={venueId}
                isLoading={saving}
                onSubmit={(data) => runGuarded(async () => {
                  try {
                    const res = await commanderFetch('/api/commander/promotions', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(data),
                    });
                    const result = await readJson(res);
                    if (!res.ok) {
                      setToast({ type: 'error', text: `Create Failed: ${extractError(result, `HTTP ${res.status}`)}` });
                      return;
                    }
                    setToast({ type: 'success', text: 'Promotion Created!' });
                    broadcastChange('settings');
                    fetchPromotions();
                    setShowCreateModal(false);
                    setUseWizard(false);
                  } catch (error) {
                    setToast({ type: 'error', text: `Create Failed: ${error?.message || 'Unknown Error'}` });
                  }
                })}
                onCancel={() => { if (!saving) { setUseWizard(false); setShowCreateModal(false); } }}
              />
            </div>
          </div>
        ) : (
          <PromotionEditor
            venueId={venueId}
            isLoading={saving}
            onSave={(data) => runGuarded(async () => {
              try {
                const res = await commanderFetch('/api/commander/promotions', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(data),
                });
                const result = await readJson(res);
                if (!res.ok) {
                  setToast({ type: 'error', text: `Create Failed: ${extractError(result, `HTTP ${res.status}`)}` });
                  return;
                }
                setToast({ type: 'success', text: 'Promotion Created!' });
                broadcastChange('settings');
                fetchPromotions();
                setShowCreateModal(false);
              } catch (error) {
                setToast({ type: 'error', text: `Create Failed: ${error?.message || 'Unknown Error'}` });
              }
            })}
            onClose={() => { if (!saving) setShowCreateModal(false); }}
          />
        )
      )}

      {/* Edit Promotion Modal */}
      {showEditModal && editingPromo && (
        <PromotionEditor
          promotion={editingPromo}
          venueId={venueId}
          isLoading={saving}
          onSave={(data) => runGuarded(async () => {
            try {
              const res = await commanderFetch(`/api/commander/promotions/${editingPromo.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ...data,
                  ...(editingPromo.updated_at ? { expected_updated_at: editingPromo.updated_at } : {}),
                }),
              });
              const result = await readJson(res);
              if (isConcurrentModificationResponse(res, result)) {
                setToast({ type: 'error', text: concurrentModificationMessage('Promotion') });
                fetchPromotions();
                setShowEditModal(false);
                setEditingPromo(null);
                return;
              }
              if (!res.ok) {
                setToast({ type: 'error', text: `Update Failed: ${extractError(result, `HTTP ${res.status}`)}` });
                return;
              }
              setToast({ type: 'success', text: 'Promotion Updated!' });
              fetchPromotions();
              broadcastChange('settings');
              setShowEditModal(false);
              setEditingPromo(null);
            } catch (error) {
              setToast({ type: 'error', text: `Update Failed: ${error?.message || 'Unknown Error'}` });
            }
          })}
          onDelete={(id) => runGuarded(async () => {
            const ok = await requestConfirm({
              title: 'Delete Promotion',
              message: 'Delete This Promotion? This Action Cannot Be Undone.',
              confirmLabel: 'Delete',
              destructive: true,
            });
            if (!ok) return;
            try {
              const res = await commanderFetch(`/api/commander/promotions/${id}`, { method: 'DELETE' });
              const json = await readJson(res);
              if (!res.ok) {
                setToast({ type: 'error', text: extractError(json, `Failed To Delete Promotion (${res.status})`) });
                return;
              }
              setToast({ type: 'success', text: 'Promotion Deleted' });
              fetchPromotions();
              broadcastChange('settings');
              setShowEditModal(false);
              setEditingPromo(null);
            } catch (error) {
              setToast({ type: 'error', text: error?.message || 'Failed To Delete Promotion. Please Try Again.' });
            }
          })}
          onClose={() => {
            if (saving) return;
            setShowEditModal(false);
            setEditingPromo(null);
          }}
        />
      )}
    </>
  );
}
