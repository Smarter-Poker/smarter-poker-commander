// This is the entire wire format for the audience, including paired tablets.
// Until the award commits, choices are secret tier indexes, never dollar values.
export function publicChest(draw, now = Date.now()) {
  if (!draw?.opened_at) return null;
  const picked = draw.picked;
  const expires = picked ? Date.parse(draw.revealed_at) + 12000 : Date.parse(draw.opened_at) + 180000;
  if (!(expires > now)) return null;
  const stage = {id:draw.id,table:draw.table_number,seat:draw.seat_number,ttl:expires-now};
  if (!picked) return stage;
  const values = [...draw.choices];
  const amounts = values.length === 3 ? values : [null,null,null];
  if (values.length < 3) {
    amounts[picked-1] = values.shift();
    if (values.length) amounts[amounts.indexOf(null)] = values.shift();
  }
  return {...stage,picked,amounts};
}
