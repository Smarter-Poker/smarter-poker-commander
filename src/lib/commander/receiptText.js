export function capitalizeReceiptText(value) {
  return String(value ?? '').replace(/(^|[\s(\/—–-])(\p{Ll})/gu,
    (_, separator, firstLetter) => separator + firstLetter.toLocaleUpperCase());
}

const literalReceiptValue = /\b(?:account|barcode|code|email|id|identification|reference|signature|ssn|tin|token)\b|#|\bnumber\b|^transaction:?$/i;

export function isLiteralReceiptValue(label, value) {
  return literalReceiptValue.test(label) ||
    /^(?:https?:\/\/|\S+@\S+|[A-F\d]{8}-[A-F\d]{4}-|<)/i.test(value);
}

export function capitalizeReceiptLine(line) {
  if (!line || typeof line !== 'object') return capitalizeReceiptText(line);
  const label = line.label ?? line.key ?? '';
  return {
    ...line,
    ...(line.label !== undefined ? { label: capitalizeReceiptText(line.label) } : {}),
    ...(line.key !== undefined ? { key: capitalizeReceiptText(line.key) } : {}),
    ...(typeof line.value === 'string' && !isLiteralReceiptValue(label, line.value)
      ? { value: capitalizeReceiptText(line.value) }
      : {}),
  };
}
