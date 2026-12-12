/**
 * ExportManager Component
 * Reference: IMPLEMENTATION_PHASES.md - Phase 6
 * Dark industrial sci-fi gaming theme
 */
import React, { useState } from 'react';
import {
  Download, FileText, FileJson, Table,
  Clock, CheckCircle, XCircle, Loader, RefreshCw,
  Users, Activity, Trophy, Gift, DollarSign, Shield, AlertCircle
} from 'lucide-react';

export const SUPPORTED_EXPORT_TYPES = [
  'players',
  'sessions',
  'tournaments',
  'analytics',
  'promotions',
  'comps',
  'audit_logs'
];

const EXPORT_TYPES = [
  { value: 'players', label: 'Player Stats', icon: Users, description: 'Player Statistics And Visit History' },
  { value: 'sessions', label: 'Sessions', icon: Activity, description: 'Player Session Data' },
  { value: 'tournaments', label: 'Tournaments', icon: Trophy, description: 'Tournament Results And Entries' },
  { value: 'analytics', label: 'Analytics', icon: Table, description: 'Daily Analytics Data' },
  { value: 'promotions', label: 'Promotions', icon: Gift, description: 'Promotion Awards' },
  { value: 'comps', label: 'Comps', icon: DollarSign, description: 'Comp Transactions' },
  { value: 'audit_logs', label: 'Audit Logs', icon: Shield, description: 'Activity Audit Trail' }
];

const FORMAT_OPTIONS = [
  { value: 'csv', label: 'CSV', icon: Table },
  { value: 'json', label: 'JSON', icon: FileJson }
];

const STATUS_CONFIG = {
  pending: { color: '#F2F7FF', icon: Clock, label: 'Pending' },
  processing: { color: '#F2F7FF', icon: Loader, label: 'Processing' },
  completed: { color: '#F2F7FF', icon: CheckCircle, label: 'Completed' },
  failed: { color: '#EF4444', icon: XCircle, label: 'Failed' },
  expired: { color: '#6B7280', icon: Clock, label: 'Expired' }
};

function extractExportError(result, fallback = 'Failed To Create Export') {
  if (!result || typeof result !== 'object') return fallback;
  if (typeof result.error === 'string' && result.error.trim()) return result.error.trim();
  if (result.error && typeof result.error === 'object' && typeof result.error.message === 'string' && result.error.message.trim()) {
    return result.error.message.trim();
  }
  if (typeof result.error_message === 'string' && result.error_message.trim()) return result.error_message.trim();
  if (result.export && typeof result.export === 'object' && typeof result.export.error_message === 'string' && result.export.error_message.trim()) {
    return result.export.error_message.trim();
  }
  if (typeof result.message === 'string' && result.message.trim()) return result.message.trim();
  return fallback;
}

function ExportJobCard({ job, onDownload, onRefresh }) {
  const status = STATUS_CONFIG[job.status] || STATUS_CONFIG.pending;
  const StatusIcon = status.icon;
  const TypeIcon = EXPORT_TYPES.find(t => t.value === job.export_type)?.icon || FileText;
  const exportLabel = String(job.export_type || 'Data').replace(/_/g, ' ');

  return (
    <div className="cmd-panel p-4">
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg flex items-center justify-center bg-[#0D192E]">
            <TypeIcon size={20} className="text-[#9FB3C8]" />
          </div>
          <div>
            <div className="font-medium text-white capitalize">
              {exportLabel} Export
            </div>
            <div className="text-xs text-[#8FA6BE]">
              {(job.format || 'CSV').toUpperCase()} - {job.created_at ? new Date(job.created_at).toLocaleString() : '--'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-1 px-2 py-1 rounded text-xs"
            style={{ backgroundColor: `${status.color}20`, color: status.color }}
          >
            <StatusIcon size={12} className={job.status === 'processing' ? 'animate-spin' : ''} />
            {status.label}
          </div>
          {job.status === 'processing' && (
            <button
              type="button"
              onClick={() => onRefresh?.(job.id)}
              className="p-1 text-[#8FA6BE] hover:text-white"
              aria-label="Refresh Export Status"
            >
              <RefreshCw size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Progress bar for processing */}
      {job.status === 'processing' && job.progress !== undefined && (
        <div className="mt-3">
          <div className="h-1 rounded-full overflow-hidden bg-[#0D192E]">
            <div
              className="h-full transition-all"
              style={{ width: `${job.progress}%`, backgroundColor: '#2D53D3' }}
            />
          </div>
          <div className="text-xs text-[#8FA6BE] mt-1">{job.progress}% Complete</div>
        </div>
      )}

      {/* Details for completed exports */}
      {job.status === 'completed' && (
        <div className="mt-3 flex items-center justify-between">
          <div className="flex items-center gap-4 text-xs text-[#8FA6BE]">
            <span>{job.row_count?.toLocaleString() || 0} Rows</span>
            <span>{formatFileSize(job.file_size)}</span>
            {job.date_from && job.date_to && (
              <span>{job.date_from} To {job.date_to}</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onDownload?.(job)}
            className="cmd-btn cmd-btn-primary flex items-center gap-1 px-3 py-1.5 text-sm"
          >
            <Download size={14} />
            Download
          </button>
        </div>
      )}

      {/* Error message */}
      {job.status === 'failed' && job.error_message && (
        <div className="mt-3 p-2 rounded-lg bg-[#EF4444]/10 text-xs text-red-400">
          {job.error_message}
        </div>
      )}

      {/* Expiration warning */}
      {job.status === 'completed' && job.expires_at && (
        <div className="mt-2 text-xs text-[#8FA6BE]">
          Expires: {new Date(job.expires_at).toLocaleDateString()}
        </div>
      )}
    </div>
  );
}

function formatFileSize(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${sizes[i]}`;
}

export default function ExportManager({
  exports = [],
  isLoading = false,
  onCreateExport,
  onDownload,
  onRefresh,
  supportedTypes
}) {
  const availableTypes = Array.isArray(supportedTypes) && supportedTypes.length > 0
    ? EXPORT_TYPES.filter(t => supportedTypes.includes(t.value))
    : EXPORT_TYPES;

  const defaultType = availableTypes[0]?.value || 'players';

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [formData, setFormData] = useState({
    export_type: defaultType,
    format: 'csv',
    date_from: '',
    date_to: ''
  });
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const handleCreate = async () => {
    setCreateError('');
    if (formData.date_from && formData.date_to && formData.date_from > formData.date_to) {
      setCreateError('Start Date Must Be On Or Before End Date');
      return;
    }

    setIsCreating(true);
    try {
      const payload = {
        export_type: formData.export_type,
        format: formData.format,
        date_from: formData.date_from ? formData.date_from.trim() : null,
        date_to: formData.date_to ? formData.date_to.trim() : null,
      };
      const result = await onCreateExport?.(payload);
      if (result === false) {
        setCreateError('Failed To Create Export. Please Try Again.');
        return;
      }
      if (result && typeof result === 'object') {
        if (result.success === false || result.error) {
          setCreateError(extractExportError(result));
          return;
        }
        const job = result.export || result;
        if (job?.status === 'failed') {
          setCreateError(extractExportError(job, 'Export Job Failed'));
          return;
        }
      }
      setShowCreateForm(false);
      setFormData({ export_type: defaultType, format: 'csv', date_from: '', date_to: '' });
    } catch (err) {
      setCreateError(err?.message || 'Failed To Create Export. Please Try Again.');
    } finally {
      setIsCreating(false);
    }
  };

  const safeExports = Array.isArray(exports) ? exports : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        {/* 2026-10-17 (Dan: "REMOVE ALL DESCRIPTIONS"): the sentence under
            this heading is gone; the section heading and its action stay. */}
        <h2 className="text-lg font-semibold text-white">Data Exports</h2>
        <button
          type="button"
          onClick={() => { setCreateError(''); setShowCreateForm(!showCreateForm); }}
          className="cmd-btn cmd-btn-primary flex items-center gap-2 px-4 py-2 text-sm"
        >
          <Download size={16} />
          New Export
        </button>
      </div>

      {/* Create form */}
      {showCreateForm && (
        <div className="cmd-panel p-4 space-y-4">
          <h3 className="font-medium text-white">Create New Export</h3>

          {createError && (
            <div className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 flex items-center gap-2 text-sm text-[#EF4444]">
              <AlertCircle size={16} className="flex-shrink-0" />
              <span>{createError}</span>
            </div>
          )}

          {/* Export type */}
          <div>
            <label className="block text-sm text-[#9FB3C8] mb-2">Export Type</label>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {availableTypes.map(type => {
                const TypeIcon = type.icon;
                const isSelected = formData.export_type === type.value;
                return (
                  <button
                    key={type.value}
                    type="button"
                    onClick={() => { setCreateError(''); setFormData({ ...formData, export_type: type.value }); }}
                    className={`p-3 rounded-lg border text-left transition-all ${
                      isSelected ? 'ring-2 ring-[#2D53D3] border-[#2D53D3] bg-[#2D53D3]/10' : 'border-[#445E77] bg-[#0D192E]'
                    }`}
                  >
                    <TypeIcon size={20} className={isSelected ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'} />
                    <div className="mt-2 font-medium text-white text-sm">{type.label}</div>
                    <div className="text-xs text-[#8FA6BE]">{type.description}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Format */}
          <div>
            <label className="block text-sm text-[#9FB3C8] mb-2">Format</label>
            <div className="flex gap-2">
              {FORMAT_OPTIONS.map(format => {
                const FormatIcon = format.icon;
                const isSelected = formData.format === format.value;
                return (
                  <button
                    key={format.value}
                    type="button"
                    onClick={() => setFormData({ ...formData, format: format.value })}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-all ${
                      isSelected ? 'ring-2 ring-[#2D53D3] border-[#2D53D3] bg-[#2D53D3]/10' : 'border-[#445E77] bg-[#0D192E]'
                    }`}
                  >
                    <FormatIcon size={16} className={isSelected ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'} />
                    <span className={isSelected ? 'text-white' : 'text-gray-300'}>{format.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Date range */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm text-[#9FB3C8] mb-2">From Date (Optional)</label>
              <input
                type="date"
                value={formData.date_from}
                onChange={(e) => { setCreateError(''); setFormData({ ...formData, date_from: e.target.value }); }}
                className="cmd-input w-full px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-sm text-[#9FB3C8] mb-2">To Date (Optional)</label>
              <input
                type="date"
                value={formData.date_to}
                onChange={(e) => { setCreateError(''); setFormData({ ...formData, date_to: e.target.value }); }}
                className="cmd-input w-full px-3 py-2"
              />
            </div>
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => { setCreateError(''); setShowCreateForm(false); }}
              className="cmd-btn cmd-btn-secondary px-4 py-2 text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCreate}
              disabled={isCreating}
              className="cmd-btn cmd-btn-primary flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50"
            >
              {isCreating ? (
                <>
                  <Loader size={14} className="animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  <Download size={14} />
                  Create Export
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Hendon Mob notice */}
      <div className="cmd-panel p-4 flex items-start gap-3">
        <Trophy size={20} className="text-[#F2F7FF] flex-shrink-0 mt-0.5" />
        <div>
          <h4 className="font-medium text-white">Hendon Mob Integration</h4>
          <p className="text-sm text-[#9FB3C8] mt-1">
            For Tournament Results, Use The Dedicated Hendon Mob Export Format Via The API:
          </p>
          <code className="block mt-2 p-2 rounded bg-[#0B1426] text-xs text-[#F2F7FF]">
            GET /api/commander/exports/hendon-mob?tournament_id=YOUR_ID
          </code>
        </div>
      </div>

      {/* Export list */}
      {isLoading && safeExports.length === 0 ? (
        <div className="space-y-3">
          {[1, 2, 3].map(i => (
            <div
              key={i}
              className="h-24 rounded-xl animate-pulse bg-[#0D192E]"
            />
          ))}
        </div>
      ) : safeExports.length === 0 ? (
        <div className="cmd-panel p-8 text-center">
          <Download size={32} className="mx-auto text-[#8FA6BE] mb-2" />
          <p className="text-[#9FB3C8]">No Exports Yet</p>
          <p className="text-sm text-[#8FA6BE]">Create An Export To Download Your Data</p>
        </div>
      ) : (
        <div className="space-y-3">
          {safeExports.map(job => (
            <ExportJobCard
              key={job.id}
              job={job}
              onDownload={onDownload}
              onRefresh={onRefresh}
            />
          ))}
        </div>
      )}
    </div>
  );
}
