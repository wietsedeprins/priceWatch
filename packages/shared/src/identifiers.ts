/**
 * GS1 identifiers (EAN-8, UPC-A/GTIN-12, EAN-13/GTIN-13, GTIN-14) with check digit validation.
 */
export function isValidGtin(value: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(value)) return false;
  const digits = value.split("").map(Number);
  const check = digits.pop()!;
  // Weights 3,1,3,1,... from the right (excluding the check digit).
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Normalise a GTIN-like input: strip spaces and dashes. */
export function normalizeGtin(value: string): string {
  return value.replace(/[\s-]/g, "");
}
