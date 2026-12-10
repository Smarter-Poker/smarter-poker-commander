export function filterBatchQuery(query, column, filter) {
  if (filter === 'hide') return query.is(column, null);
  if (filter === 'only') return query.not(column, 'is', null);
  return query;
}

export function tableMatchesTestFilter(table, game, filter) {
  const tagged = (game?.test_batch ?? game?.settings?.test_batch ?? table.tournament?.test_batch) != null;
  return filter === 'only' ? tagged : filter === 'hide' ? !tagged : true;
}
