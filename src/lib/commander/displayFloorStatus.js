import { asArray } from './apiShape';

const TABLE_BREAKS = new Set(['breaking', 'break', 'dealer_break']);

function orderedTableNumbers(values) {
  return [...new Set(values.map(Number).filter(number => Number.isInteger(number) && number > 0))]
    .sort((a, b) => a - b);
}

export function buildDisplayFloorStatus(tables, games, rotations) {
  const breakingGameTableIds = new Set(asArray(games).filter(game => game?.status === 'breaking' && game.table_id != null)
    .map(game => String(game.table_id)));
  const tableNumbers = new Map(asArray(tables).filter(table => table?.id != null)
    .map(table => [String(table.id), table.table_number]));
  return {
    table_breaks: orderedTableNumbers(asArray(tables).filter(table => table &&
      (TABLE_BREAKS.has(table.status) || breakingGameTableIds.has(String(table.id))))
      .map(table => table.table_number)),
    dealer_rotation_tables: orderedTableNumbers(asArray(rotations)
      .filter(rotation => rotation && !rotation.ended_at)
      .map(rotation => tableNumbers.get(String(rotation.table_id)) ?? rotation.table_number)),
  };
}
