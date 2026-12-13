export function capitalizeReceiptText(value) {
  return String(value ?? '').replace(/(^|[\s(\/—–-])(\p{Ll})/gu,
    (_, separator, firstLetter) => separator + firstLetter.toLocaleUpperCase());
}

const literalReceiptValue = /\b(?:account|barcode|code|email|id|identification|reference|signature|ssn|tin|token)\b|#|\bnumber\b/i;

export function capitalizeReceiptLine(line) {
  if (!line || typeof line !== 'object') return capitalizeReceiptText(line);
  const label = line.label ?? line.key ?? '';
  return {
    ...line,
    ...(line.label !== undefined ? { label: capitalizeReceiptText(line.label) } : {}),
    ...(line.key !== undefined ? { key: capitalizeReceiptText(line.key) } : {}),
    ...(typeof line.value === 'string' && !literalReceiptValue.test(label) &&
        !/^(?:https?:\/\/|\S+@\S+|[A-F\d]{8}-[A-F\d]{4}-)/i.test(line.value)
      ? { value: capitalizeReceiptText(line.value) }
      : {}),
  };
}
