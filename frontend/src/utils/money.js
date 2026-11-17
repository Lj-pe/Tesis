export function toCents(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? ""));
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0")) : 0n;
}

export function formatCurrency(cents) {
  return `S/ ${(cents / 100n).toLocaleString("es-PE")}.${(cents % 100n).toString().padStart(2, "0")}`;
}
