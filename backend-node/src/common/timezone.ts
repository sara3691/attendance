import { env } from "../config/env.js";

const SHORT_WEEKDAY_TO_PYTHON_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

export interface UniversityDateTimeInfo {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:MM:SS
  weekday: number; // 0=Mon .. 6=Sun (matches Python date.weekday())
  isoString: string;
}

export function getUniversityNow(tz = env.universityTimezone): UniversityDateTimeInfo {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hour12: false,
  });

  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const hour = parts.hour === "24" ? "00" : parts.hour;
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const timeStr = `${hour}:${parts.minute}:${parts.second}`;
  const weekday = SHORT_WEEKDAY_TO_PYTHON_INDEX[parts.weekday || "Mon"] ?? 0;

  return {
    dateStr,
    timeStr,
    weekday,
    isoString: now.toISOString(),
  };
}

export function getUniversityToday(tz = env.universityTimezone): string {
  return getUniversityNow(tz).dateStr;
}

/** Validates whether YYYY-MM-DD is a real calendar date (rejects e.g. 2026-02-30). */
export function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Computes Python-equivalent weekday (0=Mon .. 6=Sun) for a YYYY-MM-DD calendar date. */
export function getCalendarWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const jsDay = dt.getUTCDay(); // 0=Sun .. 6=Sat
  return jsDay === 0 ? 6 : jsDay - 1;
}

/** Validates IANA timezone strings using Intl.DateTimeFormat. */
export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Converts YYYY-MM-DD + 23:59:59 in any valid IANA timezone into a UTC Date. */
export function buildTimezoneEndOfDay(dateStr: string, tz = env.universityTimezone): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const approxUtcMs = Date.UTC(y!, m! - 1, d!, 23, 59, 59);
  const effectiveTz = isValidIanaTimezone(tz) ? tz : "Asia/Kolkata";
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: effectiveTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(approxUtcMs)).map((p) => [p.type, p.value]));
  const tzHour = parts.hour === "24" ? 0 : Number(parts.hour);
  const shownAsUtcMs = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    tzHour,
    Number(parts.minute),
    Number(parts.second)
  );
  const offsetMs = shownAsUtcMs - approxUtcMs;
  return new Date(approxUtcMs - offsetMs);
}
