/**
 * BlindStructureEditor - Visual Tournament Structure Builder
 * Supports Big Blind Ante (BBA) 1-tap apply, +5 Levels TDA Auto-Extend,
 * Bulk Duration Scaler, Editable Break Labels & Color-Up Chip Denomination tags,
 * Dinner & Day Breaks, Limit/Stud betting limits, Duration & Chipset Simulator,
 * Constraint-Driven Reverse Structure Builder, and 15-Sec Paste Blind Sheet Importer.
 * UI: #SMARTERDESIGN dark steel & cyan theme, Title Case labels, zero emoji.
 */
import { useState, useMemo, useEffect } from 'react';
import {
    Plus, Trash2, Coffee, ChevronUp, ChevronDown, Sparkles, Clock, ShieldCheck,
    Layers, Utensils, CalendarDays, Wand2, Upload, Download, Calculator, ClipboardPaste
} from 'lucide-react';
import {
    applyBigBlindAnte,
    extendBlindStructure,
    scaleBlindDurations,
    analyzeBlindStructure,
} from './tournamentTemplates';
import {
    simulateTournamentRun,
    calculateChipsetBreakdown,
    generateReverseStructure,
    validateStructurePreflight,
    computePlayabilityCurve,
} from '../../../lib/commander/tournamentAnalytics';
import { parseBlindStructureFlyer } from '../../../lib/commander/blindStructurePasteParser';

const DURATION_PRESETS = [10, 12, 15, 20, 30, 40, 60, 90];
const COLOR_UP_DENOMS = [
    { value: '', label: 'No Color Up' },
    { value: 25, label: 'Color Up 25s' },
    { value: 100, label: 'Color Up 100s' },
    { value: 500, label: 'Color Up 500s' },
    { value: 1000, label: 'Color Up 1Ks' },
    { value: 5000, label: 'Color Up 5Ks' },
    { value: 25000, label: 'Color Up 25Ks' },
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
    onImportMetadata = null,
    initialTool = null,
    openPasteRequest = 0,
    initialToolRequest = 0,
    readOnly = false,
    startingChips = 0,
    lateRegLevels = 0,
    gameVariant = 'nlh',
    expectedEntries = 50,
    dealerBonusChips = 0,
}) {
    const [editingIndex, setEditingIndex] = useState(null);
    const [activeTool, setActiveTool] = useState(() => (initialTool === 'paste' ? 'import' : initialTool)); // 'simulator' | 'reverse' | 'import' | null
    const [simEntries, setSimEntries] = useState(expectedEntries || 50);
    const [revTargetMinutes, setRevTargetMinutes] = useState(300);
    const [revPace, setRevPace] = useState('regular');
    const [revDinner, setRevDinner] = useState(false);
    const [importText, setImportText] = useState('');
    const [importFeedback, setImportFeedback] = useState(null);

    useEffect(() => {
        if (initialTool) {
            setActiveTool(initialTool === 'paste' ? 'import' : initialTool);
        } else if (openPasteRequest > 0 || initialToolRequest > 0) {
            setActiveTool('import');
        }
    }, [initialTool, openPasteRequest, initialToolRequest]);

    const pastePreview = useMemo(
        () => (importText.trim() ? parseBlindStructureFlyer(importText, { fallbackDuration: 20 }) : null),
        [importText]
    );

    const safeStructure = Array.isArray(structure) ? structure : [];
    const normalizedVariant = String(gameVariant || 'nlh').toLowerCase();
    const isLimitOrStud = normalizedVariant === 'lhe'
        || normalizedVariant === 'horse'
        || safeStructure.some((r) => !r?.is_break && (Number(r?.big_bet) > 0 || Number(r?.bring_in) > 0));
    const showBringIn = normalizedVariant === 'horse'
        || safeStructure.some((r) => !r?.is_break && Number(r?.bring_in) > 0);

    const stats = useMemo(
        () => analyzeBlindStructure(safeStructure, startingChips, lateRegLevels),
        [safeStructure, startingChips, lateRegLevels]
    );

    const simulation = useMemo(
        () => simulateTournamentRun({
            startingChips: startingChips || 20000,
            expectedEntries: simEntries || 50,
            blindStructure: safeStructure,
            lateRegLevels,
            dealerBonusChips,
        }),
        [safeStructure, startingChips, simEntries, lateRegLevels, dealerBonusChips]
    );

    const chipset = useMemo(
        () => calculateChipsetBreakdown({
            startingChips: startingChips || 20000,
            expectedEntries: simEntries || 50,
            blindStructure: safeStructure,
        }),
        [safeStructure, startingChips, simEntries]
    );

    const preflight = useMemo(
        () => validateStructurePreflight({
            blindStructure: safeStructure,
            startingChips: startingChips || 20000,
            lateRegLevels,
            gameVariant: normalizedVariant,
            expectedEntries: simEntries || 50,
        }),
        [safeStructure, startingChips, lateRegLevels, normalizedVariant, simEntries]
    );

    const playabilityCurve = useMemo(
        () => computePlayabilityCurve(safeStructure, startingChips || 20000, {
            lateRegLevels,
            expectedEntries: simEntries || 50,
        }),
        [safeStructure, startingChips, lateRegLevels, simEntries]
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

    function addDinnerBreak() {
        const updated = [...safeStructure];
        updated.push({ is_break: true, duration: 60, label: 'Dinner Break (60m)', is_dinner_break: true });
        onChange(updated);
    }

    function addDayBreak() {
        const updated = [...safeStructure];
        updated.push({ is_break: true, duration: 15, label: 'End Of Day 1 - Bag & Tag', is_day_break: true });
        onChange(updated);
    }

    function handleReverseBuild() {
        const result = generateReverseStructure({
            targetMinutes: revTargetMinutes,
            expectedEntries: simEntries || 50,
            startingChips: startingChips || 25000,
            pace: revPace,
            gameVariant: normalizedVariant,
            includeDinnerBreak: revDinner,
            lateRegLevels: lateRegLevels || 8,
        });
        if (result.structure.length > 0) {
            onChange(result.structure);
            setActiveTool('simulator');
        }
    }

    function handleRunImport() {
        const res = parseBlindStructureFlyer(importText, { fallbackDuration: 20 });
        if (res.levels.length > 0) {
            onChange(res.levels);
            if (typeof onImportMetadata === 'function' && res.metadata) {
                onImportMetadata(res.metadata);
            }
            const metaSummary = [];
            if (res.metadata?.buyIn) metaSummary.push(`$${res.metadata.buyIn.toLocaleString()} Buy-In`);
            if (res.metadata?.startingStack) metaSummary.push(`${res.metadata.startingStack.toLocaleString()} Stack`);
            const levelWord = res.playLevelCount === 1 ? 'Level' : 'Levels';
            const breakWord = res.breakCount === 1 ? 'Break' : 'Breaks';
            setImportFeedback({
                type: 'success',
                message: `Built ${res.playLevelCount} ${levelWord} And ${res.breakCount} ${breakWord}${metaSummary.length > 0 ? ` (${metaSummary.join(', ')})` : ''}.`,
            });
            setImportText('');
        } else {
            setImportFeedback({
                type: 'error',
                message: res.warnings[0] || 'Could Not Parse Blind Schedule.',
            });
        }
    }

    function handleExportJson() {
        const json = JSON.stringify(safeStructure, null, 2);
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(json).catch(() => {});
        }
        if (typeof window !== 'undefined' && typeof Blob !== 'undefined') {
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'tournament-blind-structure.json';
            a.click();
            URL.revokeObjectURL(url);
        }
        setImportFeedback({ type: 'success', message: 'Exported Structure JSON.' });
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
                    <p className="text-sm font-semibold text-[#F2F7FF]">
                        {formatMinutesShort(stats.totalMinutes)} ({formatMinutesShort(stats.playMinutes)} Play)
                    </p>
                </div>
                <div>
                    <p className="text-[11px] text-[#9FB3C8] uppercase tracking-wider">Ante Format</p>
                    <p className="text-sm font-semibold flex items-center gap-1 text-[#F2F7FF]">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" />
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
                        <span className="text-[#F2F7FF] font-medium">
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
                            data-testid="paste-blind-sheet-btn"
                            onClick={() => { setActiveTool(activeTool === 'import' ? null : 'import'); setImportFeedback(null); }}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-bold border transition-colors flex items-center gap-1.5 ${activeTool === 'import' ? 'bg-[#1054AE] text-white border-[#1054AE]' : 'bg-[#1054AE]/25 text-[#F2F7FF] border-[#1054AE] hover:bg-[#1054AE]/40'}`}
                            title="Paste Flyer, PokerAtlas Table, CSV, Or TDT Blind Sheet"
                        >
                            <ClipboardPaste className="w-3.5 h-3.5" />
                            Paste Blind Sheet (15-Sec Import)
                        </button>
                        <button
                            type="button"
                            onClick={handleApplyBba}
                            className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40 hover:bg-[#1054AE]/25 transition-colors flex items-center gap-1.5"
                            title="Set Ante Equal To Big Blind On All Levels"
                        >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Apply BBA
                        </button>
                        <button
                            type="button"
                            onClick={handleAutoExtendFive}
                            className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/50 hover:bg-[#1054AE]/30 transition-colors flex items-center gap-1.5"
                            title="Append 5 Standard TDA Blind Levels"
                        >
                            <Sparkles className="w-3.5 h-3.5" />
                            +5 Levels Auto-Extend
                        </button>
                        <button
                            type="button"
                            onClick={addDinnerBreak}
                            className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[#0A1829] text-[#F2F7FF] border border-[#1E3A5F] hover:border-[#1054AE] transition-colors flex items-center gap-1.5"
                            title="Append A 60-Minute Dinner Break"
                        >
                            <Utensils className="w-3.5 h-3.5" />
                            + Dinner Break
                        </button>
                        <button
                            type="button"
                            onClick={addDayBreak}
                            className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[#0A1829] text-[#F2F7FF] border border-[#1E3A5F] hover:border-[#1054AE] transition-colors flex items-center gap-1.5"
                            title="Append An End Of Day Bag & Tag Break"
                        >
                            <CalendarDays className="w-3.5 h-3.5" />
                            + Day Break
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTool(activeTool === 'simulator' ? null : 'simulator')}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-semibold border transition-colors flex items-center gap-1.5 ${activeTool === 'simulator' ? 'bg-[#1054AE] text-white border-[#1054AE]' : 'bg-[#0A1829] text-[#F2F7FF] border-[#1E3A5F] hover:border-[#1054AE]'}`}
                            title="Duration Simulator And Chipset Calculator"
                        >
                            <Calculator className="w-3.5 h-3.5" />
                            Simulator &amp; Chips
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTool(activeTool === 'reverse' ? null : 'reverse')}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-semibold border transition-colors flex items-center gap-1.5 ${activeTool === 'reverse' ? 'bg-[#1054AE] text-white border-[#1054AE]' : 'bg-[#0A1829] text-[#F2F7FF] border-[#1E3A5F] hover:border-[#1054AE]'}`}
                            title="Auto-Build Blind Structure From Target Runtime"
                        >
                            <Wand2 className="w-3.5 h-3.5" />
                            Auto-Build
                        </button>
                        <button
                            type="button"
                            onClick={() => { setActiveTool(activeTool === 'import' ? null : 'import'); setImportFeedback(null); }}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-semibold border transition-colors flex items-center gap-1.5 ${activeTool === 'import' ? 'bg-[#1054AE] text-white border-[#1054AE]' : 'bg-[#0A1829] text-[#F2F7FF] border-[#1E3A5F] hover:border-[#1054AE]'}`}
                            title="Import TTD, CSV, Text, Or JSON Structure"
                        >
                            <Upload className="w-3.5 h-3.5" />
                            Import / Export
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
                                className="px-2 py-1 rounded text-xs font-medium bg-[#0A1829] text-[#A9BDD1] border border-[#1E3A5F] hover:border-[#1054AE] hover:text-[#F2F7FF] transition-colors"
                            >
                                {m}m
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Collapsible Tool Drawers */}
            {activeTool === 'simulator' && (
                <div className="p-3 bg-[#0A1829] border border-[#1054AE]/50 rounded-lg space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white uppercase tracking-wider">Duration &amp; Chipset Simulator</span>
                        <label className="flex items-center gap-2 text-[#9FB3C8]">
                            Expected Entries:
                            <input
                                type="number"
                                min="2"
                                max="10000"
                                value={simEntries}
                                onChange={(e) => setSimEntries(Math.max(2, parseInt(e.target.value, 10) || 50))}
                                className="w-20 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded px-2 text-white text-right"
                            />
                        </label>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F]">
                            <p className="text-[10px] text-[#9FB3C8] uppercase">Est. Finish</p>
                            <p className="text-sm font-bold text-white">{simulation.projectedFinishLabel}</p>
                            <p className="text-[10px] text-[#A9BDD1]">~Level {simulation.projectedFinishLevel}</p>
                        </div>
                        <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F]">
                            <p className="text-[10px] text-[#9FB3C8] uppercase">Max Late Reg</p>
                            <p className="text-sm font-bold text-white">{simulation.maxLateRegBB > 0 ? `${simulation.maxLateRegBB} BB` : 'N/A'}</p>
                            <p className="text-[10px] text-[#A9BDD1]">Avg {simulation.avgStackLateRegBB} BB @ Close</p>
                        </div>
                        <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F]">
                            <p className="text-[10px] text-[#9FB3C8] uppercase">Total Chips In Play</p>
                            <p className="text-sm font-bold text-white">{simulation.totalChipsInPlay.toLocaleString()}</p>
                            <p className="text-[10px] text-[#A9BDD1]">~{simulation.effectiveEntries} Total Buy-Ins</p>
                        </div>
                        <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F]">
                            <p className="text-[10px] text-[#9FB3C8] uppercase">Cage Inventory</p>
                            <p className="text-sm font-bold text-white">{chipset.totalRacks} Racks</p>
                            <p className="text-[10px] text-[#A9BDD1]">{chipset.totalChipsPerPlayer} Chips / Stack</p>
                        </div>
                    </div>
                    {chipset.perPlayer.length > 0 && (
                        <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F]">
                            <p className="text-[10px] text-[#9FB3C8] uppercase mb-1">Starting Stack Barrel Breakdown ({chipset.startingChips.toLocaleString()} Chips)</p>
                            <div className="flex flex-wrap gap-2">
                                {chipset.perPlayer.map((row) => (
                                    <span key={row.denomination} className="px-2 py-0.5 rounded bg-[#1054AE]/20 border border-[#1054AE]/40 text-[#F2F7FF] font-mono">
                                        {row.count} × {row.denomination >= 1000 ? `${row.denomination / 1000}K` : row.denomination}
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}
                    {playabilityCurve.length >= 2 && (() => {
                        const maxBb = Math.max(20, ...playabilityCurve.map((p) => Math.max(p.startingStackBB, p.avgStackBB)));
                        const w = 520;
                        const h = 110;
                        const padX = 24;
                        const padY = 12;
                        const plotW = w - padX * 2;
                        const plotH = h - padY * 2;
                        const xFor = (idx) => padX + (idx / Math.max(1, playabilityCurve.length - 1)) * plotW;
                        const yFor = (bb) => padY + plotH - (Math.min(maxBb, bb) / maxBb) * plotH;
                        const avgPath = playabilityCurve.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(p.avgStackBB).toFixed(1)}`).join(' ');
                        const startPath = playabilityCurve.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(p.startingStackBB).toFixed(1)}`).join(' ');
                        const lrIdx = playabilityCurve.findIndex((p) => p.isLateRegClose);
                        return (
                            <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F]">
                                <div className="flex items-center justify-between mb-1">
                                    <p className="text-[10px] text-[#9FB3C8] uppercase">Playability Curve (Stack Depth In Big Blinds Over Time)</p>
                                    <span className="text-[10px] text-[#F2F7FF]">Solid: Projected Avg BB | Dashed: Starting Stack BB</span>
                                </div>
                                <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-28" role="img" aria-label="Playability Curve">
                                    <line x1={padX} y1={padY + plotH} x2={w - padX} y2={padY + plotH} stroke="#1E3A5F" strokeWidth="1" />
                                    <line x1={padX} y1={yFor(20)} x2={w - padX} y2={yFor(20)} stroke="#1E3A5F" strokeDasharray="3 3" strokeWidth="1" />
                                    <path d={startPath} fill="none" stroke="#9FB3C8" strokeWidth="1.5" strokeDasharray="4 3" />
                                    <path d={avgPath} fill="none" stroke="#1054AE" strokeWidth="2.2" />
                                    {lrIdx >= 0 && (
                                        <g>
                                            <line x1={xFor(lrIdx)} y1={padY} x2={xFor(lrIdx)} y2={padY + plotH} stroke="#F2F7FF" strokeDasharray="3 2" strokeWidth="1.2" />
                                            <text x={Math.min(w - 58, xFor(lrIdx) + 4)} y={padY + 10} fill="#F2F7FF" fontSize="9">Late Reg Close</text>
                                        </g>
                                    )}
                                    <text x={padX} y={h - 2} fill="#9FB3C8" fontSize="9">L1</text>
                                    <text x={w - padX - 24} y={h - 2} fill="#9FB3C8" fontSize="9">L{playabilityCurve.length}</text>
                                    <text x={2} y={padY + 8} fill="#9FB3C8" fontSize="8">{Math.round(maxBb)}BB</text>
                                </svg>
                            </div>
                        );
                    })()}
                    <div className="p-2 bg-[#0D192E] rounded border border-[#1E3A5F] space-y-1">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] text-[#9FB3C8] uppercase">TD Structure Preflight Check</span>
                            <span className={`text-[11px] font-semibold ${preflight.ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                                {preflight.ok ? `Passed (Score ${preflight.score}/100)` : `${preflight.errors.length} Error(s) Found`}
                            </span>
                        </div>
                        {preflight.errors.slice(0, 4).map((err, i) => (
                            <p key={`pf-err-${i}`} className="text-[11px] text-[#EF4444]">Error: {err.message}</p>
                        ))}
                        {preflight.warnings.slice(0, 4).map((warn, i) => (
                            <p key={`pf-warn-${i}`} className="text-[11px] text-[#F2F7FF]">Warning: {warn.message}</p>
                        ))}
                    </div>
                    {simulation.steepJumpLevels.length > 0 && (
                        <p className="text-[11px] text-[#EF4444]">
                            Steep Blind Jumps (&gt;2×): {simulation.steepJumpLevels.map((j) => `L${j.level} (${j.ratio}×)`).join(', ')}
                        </p>
                    )}
                </div>
            )}

            {!readOnly && activeTool === 'reverse' && (
                <div className="p-3 bg-[#0A1829] border border-[#1054AE]/50 rounded-lg space-y-3 text-xs">
                    <p className="font-semibold text-white uppercase tracking-wider">Reverse Structure Builder (Auto-Build From Target Runtime)</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                            <label className="text-[11px] text-[#9FB3C8] block mb-1">Target Runtime (Min)</label>
                            <input
                                type="number"
                                min="90"
                                max="1440"
                                step="30"
                                value={revTargetMinutes}
                                onChange={(e) => setRevTargetMinutes(Math.max(90, parseInt(e.target.value, 10) || 300))}
                                className="w-full h-8 bg-[#0D192E] border border-[#1E3A5F] rounded px-2 text-white"
                            />
                            <div className="flex gap-1 mt-1 flex-wrap">
                                {[180, 240, 300, 360, 480].map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => setRevTargetMinutes(m)}
                                        className={`px-1.5 py-0.5 rounded text-[10px] ${revTargetMinutes === m ? 'bg-[#1054AE] text-white' : 'bg-[#0D192E] text-[#9FB3C8]'}`}
                                    >
                                        {m / 60}h
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div>
                            <label className="text-[11px] text-[#9FB3C8] block mb-1">Expected Entries</label>
                            <input
                                type="number"
                                min="4"
                                max="5000"
                                value={simEntries}
                                onChange={(e) => setSimEntries(Math.max(4, parseInt(e.target.value, 10) || 50))}
                                className="w-full h-8 bg-[#0D192E] border border-[#1E3A5F] rounded px-2 text-white"
                            />
                        </div>
                        <div>
                            <label className="text-[11px] text-[#9FB3C8] block mb-1">Blind Pace</label>
                            <div className="grid grid-cols-3 gap-1">
                                {['turbo', 'regular', 'deep'].map((p) => (
                                    <button
                                        key={p}
                                        type="button"
                                        onClick={() => setRevPace(p)}
                                        className={`h-8 rounded capitalize font-medium ${revPace === p ? 'bg-[#1054AE] text-white' : 'bg-[#0D192E] text-[#A9BDD1]'}`}
                                    >
                                        {p}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-[#A9BDD1] cursor-pointer">
                            <input
                                type="checkbox"
                                checked={revDinner}
                                onChange={(e) => setRevDinner(e.target.checked)}
                            />
                            Include 45m Dinner Break
                        </label>
                        <button
                            type="button"
                            onClick={handleReverseBuild}
                            className="px-3 py-1.5 rounded-md bg-[#1054AE] text-white font-semibold hover:bg-[#0C55C0] transition-colors flex items-center gap-1.5"
                        >
                            <Wand2 className="w-3.5 h-3.5" />
                            Generate TDA Structure
                        </button>
                    </div>
                </div>
            )}

            {!readOnly && activeTool === 'import' && (
                <div
                    data-testid="paste-blind-sheet-drawer"
                    className="p-3 bg-[#0A1829] border border-[#1054AE]/60 rounded-lg space-y-2.5 text-xs"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <span className="font-semibold text-white uppercase tracking-wider">
                                Paste Blind Sheet (15-Sec Import) - Import From TTD / Flyer / CSV / JSON
                            </span>
                            <p className="text-[11px] text-[#9FB3C8]">
                                Paste Tonight&apos;s Flyer, PokerAtlas Table, Tournament Director (TTD), CSV, Or JSON
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={handleExportJson}
                            className="px-2.5 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF] hover:border-[#1054AE] flex items-center gap-1"
                        >
                            <Download className="w-3.5 h-3.5" />
                            Export JSON
                        </button>
                    </div>
                    <textarea
                        rows={5}
                        data-testid="paste-blind-sheet-textarea"
                        value={importText}
                        onChange={(e) => {
                            setImportText(e.target.value);
                            if (importFeedback) setImportFeedback(null);
                        }}
                        placeholder={'$150 Buy-In | 20,000 Starting Stack\nLevel 1: 100/200 (200) 20m\nLevel 2: 200/400 (400) 20m\nBreak 15 min\nLevel 3: 300/600 (600) 20m'}
                        aria-label="Paste Flyer Or Blind Sheet Text"
                        className="w-full bg-[#0D192E] border border-[#1E3A5F] rounded p-2.5 text-white font-mono text-xs focus:border-[#1054AE] focus:outline-none"
                    />
                    {pastePreview && pastePreview.levels.length > 0 && (
                        <div
                            data-testid="paste-blind-sheet-preview"
                            className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded bg-[#1054AE]/15 border border-[#1054AE]/40 text-[11px] font-semibold text-[#F2F7FF]"
                        >
                            <span>
                                {`Detected ${pastePreview.playLevelCount} ${pastePreview.playLevelCount === 1 ? 'Level' : 'Levels'}, ${pastePreview.breakCount} ${pastePreview.breakCount === 1 ? 'Break' : 'Breaks'}`}
                            </span>
                            {pastePreview.metadata?.buyIn && (
                                <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                                    {`$${pastePreview.metadata.buyIn.toLocaleString()} Buy-In`}
                                </span>
                            )}
                            {pastePreview.metadata?.startingStack && (
                                <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                                    {`${pastePreview.metadata.startingStack.toLocaleString()} Starting Stack`}
                                </span>
                            )}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        {importFeedback ? (
                            <span
                                role="status"
                                data-testid="paste-blind-sheet-feedback"
                                className={importFeedback.type === 'error' ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}
                            >
                                {importFeedback.message}
                            </span>
                        ) : (
                            <span className="text-[#9FB3C8]">Supports Flyers, Tournament Director (TDT), PokerAtlas, CSV, And JSON.</span>
                        )}
                        <button
                            type="button"
                            data-testid="apply-pasted-blind-sheet-btn"
                            onClick={handleRunImport}
                            className="px-3.5 py-1.5 rounded-md bg-[#1054AE] text-white font-semibold hover:bg-[#0C55C0] transition-colors"
                        >
                            Import Schedule
                        </button>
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
                            {isLimitOrStud && <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium">Limits</th>}
                            {showBringIn && <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium">Bring-In</th>}
                            <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium w-16">Min</th>
                            {!readOnly && <th className="px-2 py-2 text-right text-[#9FB3C8] font-medium w-28">Actions</th>}
                        </tr>
                    </thead>
                    <tbody>
                        {safeStructure.map((item, idx) => {
                            if (item.is_break) {
                                const isDinner = Boolean(item.is_dinner_break) || /dinner/i.test(String(item.label || ''));
                                const isDayEnd = Boolean(item.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(item.label || ''));
                                const BreakIcon = isDayEnd ? CalendarDays : (isDinner ? Utensils : Coffee);
                                return (
                                    <tr key={`break-${idx}`} className={`${isDayEnd ? 'bg-[#1054AE]/25' : isDinner ? 'bg-[#0C55C0]/20' : 'bg-[#1E3A5F]/30'} border-b border-[#1E3A5F]/60`}>
                                        <td colSpan={4 + (isLimitOrStud ? 1 : 0) + (showBringIn ? 1 : 0)} className="px-2 py-2">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <BreakIcon className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                                {isDinner && (
                                                    <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/30 text-[#F2F7FF] text-[10px] font-bold uppercase">
                                                        Dinner
                                                    </span>
                                                )}
                                                {isDayEnd && (
                                                    <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/40 text-[#F2F7FF] text-[10px] font-bold uppercase">
                                                        Bag &amp; Tag
                                                    </span>
                                                )}
                                                {readOnly ? (
                                                    <span className="text-[#F2F7FF] font-medium">
                                                        {item.label || 'Break'}
                                                    </span>
                                                ) : (
                                                    <>
                                                        <input
                                                            type="text"
                                                            value={item.label || 'Break'}
                                                            onChange={(e) => updateLevel(idx, 'label', e.target.value)}
                                                            aria-label="Break Label"
                                                            className="flex-1 min-w-[130px] h-7 bg-[#0D192E] border border-[#1E3A5F] rounded px-2 text-[#F2F7FF] text-xs font-medium"
                                                        />
                                                        <select
                                                            value={item.color_up || ''}
                                                            onChange={(e) => updateBreakColorUp(idx, e.target.value)}
                                                            aria-label="Color Up Denomination"
                                                            className="h-7 bg-[#0D192E] border border-[#1E3A5F] rounded px-1.5 text-[#F2F7FF] text-xs"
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
                                                    <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] text-[11px] font-medium">
                                                        Color Up {item.color_up >= 1000 ? `${item.color_up / 1000}K` : item.color_up}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="px-2 py-2 text-right text-[#F2F7FF]">
                                            {readOnly ? (
                                                `${item.duration}m`
                                            ) : (
                                                <input
                                                    type="number"
                                                    value={item.duration}
                                                    onChange={(e) => updateLevel(idx, 'duration', parseInt(e.target.value, 10) || 5)}
                                                    aria-label="Break Minutes"
                                                    className="w-14 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-center text-[#F2F7FF] text-sm"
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
                                                    className="px-1 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] text-[10px] font-sans font-semibold"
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
                                    {isLimitOrStud && (
                                        <td className="px-2 py-2 text-right text-[#A9BDD1] font-mono text-xs">
                                            {!readOnly && isEditing ? (
                                                <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                                                    <input
                                                        type="number"
                                                        value={item.small_bet || item.big_blind || 0}
                                                        onChange={(e) => updateLevel(idx, 'small_bet', parseInt(e.target.value, 10) || 0)}
                                                        aria-label="Small Bet"
                                                        className="w-16 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-right text-white text-xs px-1"
                                                    />
                                                    <span>/</span>
                                                    <input
                                                        type="number"
                                                        value={item.big_bet || (item.big_blind ? item.big_blind * 2 : 0)}
                                                        onChange={(e) => updateLevel(idx, 'big_bet', parseInt(e.target.value, 10) || 0)}
                                                        aria-label="Big Bet"
                                                        className="w-16 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-right text-white text-xs px-1"
                                                    />
                                                </div>
                                            ) : (
                                                `${Number(item.small_bet || item.big_blind || 0).toLocaleString()}/${Number(item.big_bet || (item.big_blind || 0) * 2).toLocaleString()}`
                                            )}
                                        </td>
                                    )}
                                    {showBringIn && (
                                        <td className="px-2 py-2 text-right text-[#A9BDD1] font-mono text-xs">
                                            {!readOnly && isEditing ? (
                                                <input
                                                    type="number"
                                                    value={item.bring_in || 0}
                                                    onChange={(e) => updateLevel(idx, 'bring_in', parseInt(e.target.value, 10) || 0)}
                                                    onClick={(e) => e.stopPropagation()}
                                                    aria-label="Bring In"
                                                    className="w-16 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-right text-white text-xs px-1"
                                                />
                                            ) : (
                                                Number(item.bring_in || 0) > 0 ? Number(item.bring_in).toLocaleString() : '-'
                                            )}
                                        </td>
                                    )}
                                    <td className="px-2 py-2 text-right text-[#F2F7FF]">
                                        {!readOnly && isEditing ? (
                                            <input
                                                type="number"
                                                value={item.duration}
                                                onChange={(e) => updateLevel(idx, 'duration', parseInt(e.target.value, 10) || 1)}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-14 h-7 bg-[#0D192E] border border-[#1E3A5F] rounded text-center text-[#F2F7FF] text-sm"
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
                                                    className="p-1 hover:bg-[#1054AE]/20 rounded transition-colors"
                                                    title="Insert Break After"
                                                >
                                                    <Coffee className="w-3.5 h-3.5 text-[#F2F7FF]" />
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
                        className="py-2 border border-dashed border-[#1E3A5F] rounded-lg text-sm text-[#9FB3C8] hover:text-[#F2F7FF] hover:border-[#1054AE] transition-colors flex items-center justify-center gap-2"
                    >
                        <Plus className="w-4 h-4" />
                        Add Next Level
                    </button>
                    <button
                        type="button"
                        onClick={handleAutoExtendFive}
                        className="py-2 border border-dashed border-[#1E3A5F] rounded-lg text-sm text-[#F2F7FF] hover:text-[#F2F7FF] hover:border-[#1054AE] transition-colors flex items-center justify-center gap-2"
                    >
                        <Layers className="w-4 h-4" />
                        Extend +5 Levels
                    </button>
                </div>
            )}
        </div>
    );
}
