/**
 * BlindStructureEditor — Visual Tournament Structure Builder
 * Supports Big Blind Ante (BBA) 1-tap apply, +5 Levels TDA Auto-Extend,
 * Bulk Duration Scaler, Editable Break Labels & Color-Up Chip Denomination tags,
 * Reordering, and Live Structure Analytics (Starting BB, Late-Reg Close Time & BB).
 * UI: #SMARTERDESIGN dark steel & cyan theme, Title Case labels, zero emoji.
 */
import { useState, useMemo } from 'react';
import {
    Plus, Trash2, Coffee, ChevronUp, ChevronDown, Sparkles, Clock, ShieldCheck, Layers
} from 'lucide-react';
import {
    applyBigBlindAnte,
    extendBlindStructure,
    scaleBlindDurations,
    analyzeBlindStructure,
} from './tournamentTemplates';

const DURATION_PRESETS = [10, 12, 15, 20, 30, 40];
const COLOR_UP_DENOMS = [
    { value: '', label: 'No Color Up' },
    { value: 25, label: 'Color Up 25s' },
    { value: 100, label: 'Color Up 100s' },
    { value: 500, label: 'Color Up 500s' },
    { value: 1000, label: 'Color Up 1Ks' },
    { value: 5000, label: 'Color Up 5Ks' },
];

function formatMinutesShort(totalMinutes) {
    const hrs = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hrs === 0) return `${mins}m`;
    if (mins === 0) return `${hrs}h`;
    return `${hrs}h ${mins}m`;
}

export default function BlindStructureEditor({
    structure = [],
    onChange,
    readOnly = false,
    startingChips = 0,
    lateRegLevels = 0,
}) {
    const [editingIndex, setEditingIndex] = useState(null);

    const safeStructure = Array.isArray(structure) ? structure : [];

    const stats = useMemo(
        () => analyzeBlindStructure(safeStructure, startingChips, lateRegLevels),
        [safeStructure, startingChips, lateRegLevels]
    );

    function updateLevel(index, field, value) {
        const updated = [...safeStructure];
        updated[index] = { ...updated[index], [field]: value };
        onChange(updated);
    }

    function updateBreakColorUp(index, rawVal) {
        const updated = [...safeStructure];
        const current = { ...updated[index] };
        const denom = rawVal ? parseInt(rawVal, 10) : null;
        if (denom) {
            current.color_up = denom;
            const denomLabel = denom >= 1000 ? `${denom / 1000}Ks` : `${denom}s`;
            if (!current.label || /^Break(\s*\+\s*Color Up.*)?$/i.test(current.label.trim())) {
                current.label = `Break + Color Up ${denomLabel}`;
            }
        } else {
            delete current.color_up;
        }
        updated[index] = current;
        onChange(updated);
    }

    function addLevel() {
        onChange(extendBlindStructure(safeStructure, 1));
    }

    function handleAutoExtendFive() {
        onChange(extendBlindStructure(safeStructure, 5));
    }

    function handleApplyBba() {
        onChange(applyBigBlindAnte(safeStructure, 1));
    }

    function handleScaleDuration(minutes) {
        onChange(scaleBlindDurations(safeStructure, minutes));
    }

    function addBreak(afterIndex) {
        const updated = [...safeStructure];
        updated.splice(afterIndex + 1, 0, { is_break: true, duration: 10, label: 'Break' });
        onChange(updated);
    }

    function removeLevel(index) {
        const updated = safeStructure.filter((_, i) => i !== index);
        let levelNum = 1;
        const renumbered = updated.map((item) => {
            if (item.is_break) return item;
            return { ...item, level: levelNum++ };
        });
        onChange(renumbered);
    }

    function moveLevel(index, direction) {
        if ((direction === -1 && index === 0) || (direction === 1 && index === safeStructure.length - 1)) return;
        const updated = [...safeStructure];
        const temp = updated[index];
        updated[index] = updated[index + direction];
        updated[index + direction] = temp;
        let levelNum = 1;
        const renumbered = updated.map((item) => {
            if (item.is_break) return item;
            return { ...item, level: levelNum++ };
        });
        onChange(renumbered);
    }

    return (
        <div className="space-y-3">
            {/* Structure Analytics Summary Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 bg-[#0A1829] border border-[#445E77]/60 rounded-lg">
                <div>
                    <p className="text-[11px] text-[#9FB3C8] uppercase tracking-wider">Levels / Breaks</p>
                    <p className="text-sm font-semibold text-white">
                        {stats.playLevels} {stats.playLevels === 1 ? 'Level' : 'Levels'}, {stats.breakCount} {stats.breakCount === 1 ? 'Break' : 'Breaks'}
                    </p>
                </div>
                <div>
                    <p className="text-[11px] text-[#9FB3C8] uppercase tracking-wider">Est. Runtime</p>
                    <p className="text-sm font-semibold text-[#22D3EE]">
                        {formatMinutesShort(stats.totalMinutes)} ({formatMinutesShort(stats.playMinutes)} Play)
                    </p>
                </div>
                <div>
                    <p className="text-[11px] text-[#9FB3C8] uppercase tracking-wider">Ante Format</p>
                    <p className="text-sm font-semibold flex items-center gap-1 text-[#86DAFF]">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#86DAFF]" />
                        {stats.isBba ? 'Big Blind Ante' : 'Custom Ante'}
                    </p>
                </div>
                <div>
                    <p className="text-[11px] text-[#9FB3C8] uppercase tracking-wider">
                        {stats.startingBB > 0 ? 'Stack Depth' : 'Avg Blind Jump'}
                    </p>
                    <p className="text-sm font-semibold text-white">
                        {stats.startingBB > 0 ? (
                            <>
                                {stats.startingBB} BB
                                {stats.lateRegBB > 0 ? ` (${stats.lateRegBB} BB @ LR)` : ''}
                            </>
                        ) : (
                            `+${stats.avgEscalationPct}% / Level`
                        )}
                    </p>
                </div>
            </div>

            {stats.lateRegMinutes > 0 && lateRegLevels > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#A9BDD1]">
                    <span>
                        Late Registration Closes After <strong className="text-white">Level {lateRegLevels}</strong> ({formatMinutesShort(stats.lateRegMinutes)} Elapsed)
                    </span>
                    {stats.colorUpCount > 0 && (
                        <span className="text-[#22D3EE] font-medium">
                            {stats.colorUpCount} Color-Up Break{stats.colorUpCount === 1 ? '' : 's'} Scheduled
                        </span>
                    )}
                </div>
            )}

            {/* TD Quick-Action Toolbar */}
            {!readOnly && (
                <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg">
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={handleApplyBba}
                            className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[#22D3EE]/15 text-[#22D3EE] border border-[#22D3EE]/40 hover:bg-[#22D3EE]/25 transition-colors flex items-center gap-1.5"
                            title="Set Ante Equal To Big Blind On All Levels"
                        >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Apply BBA
                        </button>
                        <button
                            type="button"
                            onClick={handleAutoExtendFive}
                            className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[#1981EC]/20 text-[#86DAFF] border border-[#1981EC]/50 hover:bg-[#1981EC]/30 transition-colors flex items-center gap-1.5"
                            title="Append 5 Standard TDA Blind Levels"
                        >
                            <Sparkles className="w-3.5 h-3.5" />
                            +5 Levels Auto-Extend
                        </button>
                    </div>
                    <div className="flex items-center gap-1 flex-wrap">
                        <span className="text-[11px] text-[#9FB3C8] flex items-center gap-1 mr-1">
                            <Clock className="w-3 h-3" />
                            All Levels:
                        </span>
                        {DURATION_PRESETS.map((m) => (
                            <button
                                key={m}
                                type="button"
                                onClick={() => handleScaleDuration(m)}
                                className="px-2 py-1 rounded text-xs font-medium bg-[#0A1829] text-[#A9BDD1] border border-[#1E3A5F] hover:border-[#22D3EE] hover:text-[#22D3EE] transition-colors"
                            >
                                {m}m
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Level Table */}
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead>
                        <tr className="border-b border-[#1E3A5F]">
                            <th className="px-2 py-2 text-left text-[#9FB3C8] font-medium w-12">Lvl</th>
                            <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium">SB</th>
                            <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium">BB</th>
                            <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium">Ante</th>
                            <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium w-16">Min</th>
                            {!readOnly && <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium w-28">Actions</th>}
                        </tr>
                    </thead>
                    <tbody>
                        {safeStructure.map((item, idx) => {
                            if (item.is_break) {
                                return (
                                    <tr key={`break-${idx}`} className="bg-[#1E3A5F]/30 border-b border-[#1E3A5F]/60">
                                        <td colSpan={readOnly ? 4 : 4} className="px-2 py-2">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <Coffee className="w-4 h-4 text-[#22D3EE] flex-shrink-0" />
                                                {readOnly ? (
                                                    <span className="text-[#22D3EE] font-medium">
                                                        {item.label || 'Break'}
                                                    </span>
                                                ) : (
                                                    <>
                                                        <input
                                                            type="text"
                                                            value={item.label || 'Break'}
                                                            onChange={(e) => updateLevel(idx, 'label', e.target.value)}
                                                            aria-label="Break Label"
                                                            className="flex-1 min-w-[130px] h-7 bg-[#0D192E] border border-[#1E3A5F] rounded px-2 text-[#22D3EE] text-xs font-medium"
                                                        />
                                                        <select
                                                            value={item.color_up || ''}
                                                            onChange={(e) => updateBreakColorUp(idx, e.target.value)}
                                                            aria-label="Color Up Denomination"
                                                            className="h-7 bg-[#0D192E] border border-[#1E3A5F] rounded px-1.5 text-[#86DAFF] text-xs"
                                                        >
                                                            {COLOR_UP_DENOMS.map((opt) => (
                                                                <option key={opt.label} value={opt.value}>
                                                                    {opt.label}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    </>
                                                )}
                                                {readOnly && item.color_up && (
                                                    <span className="px-1.5 py-0.5 rounded bg-[#22D3EE]/15 text-[#86DAFF] text-[11px] font-medium">
                                                        Color Up {item.color_up >= 1000 ? `${item.color_up / 1000}K` : item.color_up}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="px-2 py-2 text-right text-[#22D3EE]">
                                            {readOnly ? (
                                                `${item.duration}m`
                                            ) : (
                                                <input
                                                    type="number"
                                                    value={item.duration}
                                                    onChange={(e) => updateLevel(idx, 'duration', parseInt(e.target.value, 10) || 5)}
                                                    aria-label="Break Minutes"
                                                    className="w-14 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-center text-[#22D3EE] text-sm"
                                                />
                                            )}
                                        </td>
                                        {!readOnly && (
                                            <td className="px-2 py-2 text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => moveLevel(idx, -1)}
                                                        disabled={idx === 0}
                                                        className="p-1 hover:bg-[#1E3A5F] rounded disabled:opacity-30 transition-colors"
                                                        title="Move Up"
                                                    >
                                                        <ChevronUp className="w-3.5 h-3.5 text-[#9FB3C8]" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => moveLevel(idx, 1)}
                                                        disabled={idx === safeStructure.length - 1}
                                                        className="p-1 hover:bg-[#1E3A5F] rounded disabled:opacity-30 transition-colors"
                                                        title="Move Down"
                                                    >
                                                        <ChevronDown className="w-3.5 h-3.5 text-[#9FB3C8]" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => removeLevel(idx)}
                                                        className="p-1 hover:bg-[#EF4444]/20 rounded transition-colors"
                                                        title="Remove Break"
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5 text-[#EF4444]" />
                                                    </button>
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                );
                            }

                            const isEditing = editingIndex === idx;
                            const isLateRegBoundary = lateRegLevels > 0 && item.level === lateRegLevels;

                            return (
                                <tr
                                    key={`level-${idx}`}
                                    className={`border-b border-[#1E3A5F]/50 hover:bg-[#132240]/50 transition-colors ${isEditing ? 'bg-[#132240]' : ''}`}
                                    onClick={() => !readOnly && setEditingIndex(isEditing ? null : idx)}
                                >
                                    <td className="px-2 py-2 text-[#9FB3C8] font-mono">
                                        <div className="flex items-center gap-1">
                                            <span>{item.level}</span>
                                            {isLateRegBoundary && (
                                                <span
                                                    className="px-1 py-0.5 rounded bg-[#22D3EE]/15 text-[#22D3EE] text-[10px] font-sans font-semibold"
                                                    title="Last Level Of Late Registration"
                                                >
                                                    LR
                                                </span>
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-2 py-2 text-right text-white">
                                        {!readOnly && isEditing ? (
                                            <input
                                                type="number"
                                                value={item.small_blind}
                                                onChange={(e) => updateLevel(idx, 'small_blind', parseInt(e.target.value, 10) || 0)}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-20 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-right text-white text-sm px-2"
                                            />
                                        ) : (
                                            Number(item.small_blind || 0).toLocaleString()
                                        )}
                                    </td>
                                    <td className="px-2 py-2 text-right text-white font-medium">
                                        {!readOnly && isEditing ? (
                                            <input
                                                type="number"
                                                value={item.big_blind}
                                                onChange={(e) => updateLevel(idx, 'big_blind', parseInt(e.target.value, 10) || 0)}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-20 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-right text-white text-sm px-2"
                                            />
                                        ) : (
                                            Number(item.big_blind || 0).toLocaleString()
                                        )}
                                    </td>
                                    <td className="px-2 py-2 text-right text-[#A9BDD1]">
                                        {!readOnly && isEditing ? (
                                            <input
                                                type="number"
                                                value={item.ante}
                                                onChange={(e) => updateLevel(idx, 'ante', parseInt(e.target.value, 10) || 0)}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-20 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-right text-[#A9BDD1] text-sm px-2"
                                            />
                                        ) : (
                                            Number(item.ante || 0) > 0 ? Number(item.ante).toLocaleString() : '-'
                                        )}
                                    </td>
                                    <td className="px-2 py-2 text-right text-[#22D3EE]">
                                        {!readOnly && isEditing ? (
                                            <input
                                                type="number"
                                                value={item.duration}
                                                onChange={(e) => updateLevel(idx, 'duration', parseInt(e.target.value, 10) || 1)}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-14 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-center text-[#22D3EE] text-sm"
                                            />
                                        ) : (
                                            `${item.duration}m`
                                        )}
                                    </td>
                                    {!readOnly && (
                                        <td className="px-2 py-2 text-right">
                                            <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                                                <button
                                                    type="button"
                                                    onClick={() => moveLevel(idx, -1)}
                                                    disabled={idx === 0}
                                                    className="p-1 hover:bg-[#1E3A5F] rounded disabled:opacity-30 transition-colors"
                                                    title="Move Up"
                                                >
                                                    <ChevronUp className="w-3.5 h-3.5 text-[#9FB3C8]" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => moveLevel(idx, 1)}
                                                    disabled={idx === safeStructure.length - 1}
                                                    className="p-1 hover:bg-[#1E3A5F] rounded disabled:opacity-30 transition-colors"
                                                    title="Move Down"
                                                >
                                                    <ChevronDown className="w-3.5 h-3.5 text-[#9FB3C8]" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => addBreak(idx)}
                                                    className="p-1 hover:bg-[#22D3EE]/20 rounded transition-colors"
                                                    title="Insert Break After"
                                                >
                                                    <Coffee className="w-3.5 h-3.5 text-[#22D3EE]" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => removeLevel(idx)}
                                                    className="p-1 hover:bg-[#EF4444]/20 rounded transition-colors"
                                                    title="Remove Level"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5 text-[#EF4444]" />
                                                </button>
                                            </div>
                                        </td>
                                    )}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {/* Footer Add Controls */}
            {!readOnly && (
                <div className="grid grid-cols-2 gap-2">
                    <button
                        type="button"
                        onClick={addLevel}
                        className="py-2 border border-dashed border-[#1E3A5F] rounded-lg text-sm text-[#9FB3C8] hover:text-[#22D3EE] hover:border-[#22D3EE] transition-colors flex items-center justify-center gap-2"
                    >
                        <Plus className="w-4 h-4" />
                        Add Next Level
                    </button>
                    <button
                        type="button"
                        onClick={handleAutoExtendFive}
                        className="py-2 border border-dashed border-[#1E3A5F] rounded-lg text-sm text-[#86DAFF] hover:text-[#22D3EE] hover:border-[#22D3EE] transition-colors flex items-center justify-center gap-2"
                    >
                        <Layers className="w-4 h-4" />
                        Extend +5 Levels
                    </button>
                </div>
            )}
        </div>
    );
}
