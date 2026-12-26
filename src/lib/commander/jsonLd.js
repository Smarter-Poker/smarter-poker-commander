/**
 * Safe JSON-LD serializer for `<script type="application/ld+json">`.
 *
 * Plain `JSON.stringify` does NOT escape `<`, `>`, `&`, U+2028, or U+2029,
 * allowing an attacker-controlled string containing `</script><script>...`
 * to break out of the `<script>` tag and execute arbitrary Stored XSS.
 */
export function serializeJsonLd(data) {
  return JSON.stringify(data ?? {})
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
