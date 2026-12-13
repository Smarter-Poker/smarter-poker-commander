import { DEFAULT_CLOCK_DISPLAY_OPTIONS, DEFAULT_CLOCK_THEME } from './clockDisplayDefaults';

// An empty option is stored as null on a tournament. That is the existing TV
// contract for using the original board, including any event color override.
// Only room-owned presets have a database ID. Never seed rows during a read.
export function clockPresetOptions(presets = []) {
    const saved = presets.filter(preset => preset?.id);
    return [{
        id: '',
        name: 'Tournament Clock',
        theme: DEFAULT_CLOCK_THEME,
        display_options: DEFAULT_CLOCK_DISPLAY_OPTIONS,
        is_default: !saved.some(preset => preset.is_default),
    }, ...saved];
}

// The original always remains available. Restoring it just removes the
// room's explicit default, without deleting or editing any event assignment.
export function clockDefaultChange(preset, saved) {
    if (!preset || preset.is_default) return null;
    if (preset.id) return { id: preset.id, is_default: true };
    const current = saved.find(row => row.id && row.is_default);
    return current ? { id: current.id, is_default: false } : null;
}
