/**
 * Formats currency / numeric amounts with standard thousand/comma separators
 * (e.g. 150000 -> "150,000", 1500.5 -> "1,500.50").
 */
export function formatAmount(
  value: number | string | null | undefined,
  decimals?: number
): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return decimals ? (0).toFixed(decimals) : "0";
  if (typeof decimals === "number") {
    return num.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
  const isInt = Math.abs(num - Math.round(num)) < 1e-9;
  return num.toLocaleString("en-US", {
    minimumFractionDigits: isInt ? 0 : 2,
    maximumFractionDigits: 2,
  });
}
