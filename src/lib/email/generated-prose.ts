// The model may shape tone, but commercial numbers are rendered separately by
// deterministic templates. Reject prose containing a number or currency marker so
// it cannot add or contradict an authorised rate.
export function isSafeGeneratedEmailProse(...parts: string[]): boolean {
  return parts.every((part) => !/[\d£$€¥]/.test(part));
}
