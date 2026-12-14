export function floorAnnouncement(row, level, manualBreak = null, bigBlindAnte = false) {
  if (manualBreak || row?.is_break || row?.isBreak) {
    const minutes = Number(manualBreak || row?.duration || row?.duration_minutes);
    if (!(minutes > 0)) return null;
    return `Players and dealers, finish up the hand you are on, and then go on a ${minutes} minute break.`;
  }
  const small = Number(row?.small_blind ?? row?.small ?? row?.sb);
  const big = Number(row?.big_blind ?? row?.big ?? row?.bb);
  if (!(small >= 0 && big > 0)) return null;
  const ante = Number(row?.ante ?? row?.big_blind_ante ?? row?.bba ?? 0);
  const name = bigBlindAnte || row?.big_blind_ante || row?.bba ? 'Big Blind Ante' : 'Ante';
  return `Players And Dealers, Level ${level}. Small Blind ${small}. Big Blind ${big}. `
    + (ante > 0 ? `${name} ${ante}.` : 'No Ante.');
}
