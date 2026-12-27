// The configured rebuy amount funds the pool. Only the gross price goes to the drawer.
export function rebuyPrice(t) {
  const cents = (n) => Math.round((Number(n) || 0) * 100);
  return (cents(t?.rebuy_amount) + cents(t?.buyin_fee)) / 100;
}
