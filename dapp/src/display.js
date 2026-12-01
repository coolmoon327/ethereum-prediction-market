import { formatEther, formatUnits } from "ethers";

export const short = value => value ? `${value.slice(0, 6)}…${value.slice(-4)}` : "—";
export const fmt = (value, digits = 4) => value === undefined || value === null ? "—" : Number(formatEther(value)).toFixed(digits);
export const fmtProduct = (value, digits = 4) => value === undefined || value === null ? "—" : Number(formatUnits(value, 36)).toFixed(digits);
export const fmtGwei = (value, digits = 6) => value === undefined || value === null ? "—" : Number(formatUnits(value, 9)).toFixed(digits);
export const pricePct = value => value === undefined || value === null ? "—" : (Number(formatEther(value)) * 100).toFixed(2);
export const timeText = value => value ? new Date(value * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
export const fullTime = value => value ? new Date(value * 1000).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
export const bigIntText = value => value === undefined || value === null ? "—" : value.toLocaleString();

export function formatValue(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
  return JSON.stringify(value, (_, nested) => typeof nested === "bigint" ? nested.toString() : nested);
}

export function rawJson(value) {
  return JSON.stringify(value, (_, nested) => typeof nested === "bigint" ? nested.toString() : nested, 2);
}
