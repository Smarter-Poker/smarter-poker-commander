import { parseBlindStructure, displayLevelNumber } from './tournamentClockEngine';

export function clockSnapshot(tournament) {
    // Freeze the clock at publication. Retries after a level change retain the original snapshot.
    const share_card_meta = {};
    const levels = parseBlindStructure(tournament.blind_structure);
    const index = tournament.current_level;
    const blind = Number.isInteger(index) && levels[index];
    if (blind && ['running', 'paused', 'break', 'completed'].includes(tournament.status)) {
        share_card_meta.report = blind.is_break ? { is_break: true } : {
            level: displayLevelNumber(levels, index),
            sb: Number(blind.small_blind), bb: Number(blind.big_blind), ante: Number(blind.ante || 0),
        };
    }
    return share_card_meta;
}
