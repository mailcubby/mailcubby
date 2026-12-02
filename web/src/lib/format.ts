import type { Address, ProjectColor } from "@/lib/api";
import { getLocale, type SupportedLocale, t, tp } from "@/lib/i18n";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

interface LocaleFormatters {
  time24: Intl.DateTimeFormat;
  time12: Intl.DateTimeFormat;
  monthDay: Intl.DateTimeFormat;
  monthDayYear: Intl.DateTimeFormat;
  exactLocal24: Intl.DateTimeFormat;
  exactLocal12: Intl.DateTimeFormat;
  exactUtc: Intl.DateTimeFormat;
  number: Intl.NumberFormat;
  byte: Intl.NumberFormat;
  percent: Intl.NumberFormat;
  uptime: Record<UptimeUnit, Intl.NumberFormat>;
}

type UptimeUnit = "day" | "hour" | "minute" | "second";

const formattersCache = new Map<SupportedLocale, LocaleFormatters>();

function getFormatters(locale: SupportedLocale = getLocale()): LocaleFormatters {
  let cached = formattersCache.get(locale);
  if (cached) {
    return cached;
  }
  // Keep "12 Nov" / "14:03" formatting conventions for English while adapting all
  // other locales to their native Intl conventions.
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const time12Locale = locale === "en" ? "en-US" : locale;
  const numberLocale = locale === "en" ? "en-US" : locale;
  const unitFormatter = (unit: UptimeUnit) =>
    new Intl.NumberFormat(numberLocale, { style: "unit", unit, unitDisplay: "narrow" });
  cached = {
    time24: new Intl.DateTimeFormat(dateLocale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    time12: new Intl.DateTimeFormat(time12Locale, {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }),
    monthDay: new Intl.DateTimeFormat(dateLocale, {
      day: "numeric",
      month: "short",
    }),
    monthDayYear: new Intl.DateTimeFormat(dateLocale, {
      day: "numeric",
      month: "short",
      year: "numeric",
    }),
    exactLocal24: new Intl.DateTimeFormat(dateLocale, {
      dateStyle: "medium",
      timeStyle: "medium",
      hour12: false,
    }),
    exactLocal12: new Intl.DateTimeFormat(time12Locale, {
      dateStyle: "medium",
      timeStyle: "medium",
      hour12: true,
    }),
    exactUtc: new Intl.DateTimeFormat(dateLocale, {
      dateStyle: "medium",
      timeStyle: "medium",
      timeZone: "UTC",
      hour12: false,
    }),
    number: new Intl.NumberFormat(numberLocale),
    byte: new Intl.NumberFormat(numberLocale, {
      maximumFractionDigits: 1,
    }),
    percent: new Intl.NumberFormat(numberLocale, {
      style: "percent",
      maximumFractionDigits: 1,
    }),
    uptime: {
      day: unitFormatter("day"),
      hour: unitFormatter("hour"),
      minute: unitFormatter("minute"),
      second: unitFormatter("second"),
    },
  };
  formattersCache.set(locale, cached);
  return cached;
}

function toDate(value: string | number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Formats a timestamp relative to `now` following docs/UI.md section 4 item 11:
 * `now`, `3m`, `2h`, `Yesterday 14:03`, `12 Nov`, or `12 Nov 2025` for prior years.
 */
export function formatRelativeTime(
  value: string | number | Date,
  now: Date = new Date(),
  hour24 = true,
): string {
  const date = toDate(value);
  const timeMs = date.getTime();
  if (Number.isNaN(timeMs)) {
    return "";
  }

  const fmt = getFormatters();
  const diffMs = now.getTime() - timeMs;

  if (diffMs < 45_000 && diffMs >= -60_000) {
    return t("format.now");
  }

  if (diffMs >= 45_000 && diffMs < HOUR_MS) {
    const mins = Math.max(1, Math.floor(diffMs / MINUTE_MS));
    return t("format.minutesShort", { count: mins });
  }

  const dateDay = startOfLocalDay(date);
  const nowDay = startOfLocalDay(now);
  const dayDiff = Math.round((nowDay - dateDay) / (24 * HOUR_MS));

  if (diffMs >= HOUR_MS && diffMs < 24 * HOUR_MS && dayDiff === 0) {
    const hours = Math.floor(diffMs / HOUR_MS);
    return t("format.hoursShort", { count: hours });
  }

  if (dayDiff === 1) {
    return t("format.yesterday", {
      time: (hour24 ? fmt.time24 : fmt.time12).format(date),
    });
  }

  if (date.getFullYear() === now.getFullYear()) {
    return fmt.monthDay.format(date);
  }

  return fmt.monthDayYear.format(date);
}

export function formatExactTimestamp(
  value: string | number | Date,
  hour24 = true,
): {
  local: string;
  utc: string;
  combined: string;
} {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) {
    return { local: "", utc: "", combined: "" };
  }
  const fmt = getFormatters();
  const local = (hour24 ? fmt.exactLocal24 : fmt.exactLocal12).format(date);
  const utc = `${fmt.exactUtc.format(date)} UTC`;
  return {
    local,
    utc,
    combined: `${local} (${utc})`,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return `0 ${t("format.byteUnit.b")}`;
  }
  const units = [
    t("format.byteUnit.b"),
    t("format.byteUnit.kb"),
    t("format.byteUnit.mb"),
    t("format.byteUnit.gb"),
    t("format.byteUnit.tb"),
  ];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const unit = units[unitIndex] ?? units[0];
  if (unitIndex === 0) {
    return `${Math.round(value)} ${unit}`;
  }
  return `${getFormatters().byte.format(value)} ${unit}`;
}

export function formatCount(count: number): string {
  return getFormatters().number.format(count);
}

export function formatRetentionAge(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return t("format.unlimited");
  }
  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return tp("format.day", days, { count: formatCount(days) });
  }
  if (seconds % 3_600 === 0) {
    const hours = seconds / 3_600;
    return tp("format.hour", hours, { count: formatCount(hours) });
  }
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return tp("format.minute", minutes, { count: formatCount(minutes) });
  }
  return tp("format.second", seconds, { count: formatCount(seconds) });
}

/** Formats a number with at most one fraction digit in the active locale. */
export function formatDecimal(value: number): string {
  return getFormatters().byte.format(value);
}

/** Formats a 0-100 percentage value with at most one fraction digit in the active locale. */
export function formatPercentage(value: number): string {
  return getFormatters().percent.format(value / 100);
}

export function formatUptime(seconds: number): string {
  const units = getFormatters().uptime;
  if (!Number.isFinite(seconds) || seconds < 0) {
    return units.second.format(0);
  }
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(units.day.format(days));
  }
  if (hours > 0 || days > 0) {
    parts.push(units.hour.format(hours));
  }
  if (minutes > 0 || hours > 0 || days > 0) {
    parts.push(units.minute.format(minutes));
  }
  if (days === 0) {
    parts.push(units.second.format(secs));
  }
  return parts.join(" ");
}

/** Formats an SMTP TLS mode for display: STARTTLS, implicit TLS or none. */
export function formatTlsMode(mode: "starttls" | "tls" | "none"): string {
  if (mode === "starttls") return "STARTTLS";
  if (mode === "tls") return t("settings.smtp.tlsImplicit");
  return t("settings.smtp.tlsNone");
}

export function formatAddress(addr: Address): string {
  if (addr.name && addr.address) {
    return `${addr.name} <${addr.address}>`;
  }
  return addr.address || addr.name || t("common.unknown");
}

export function getSenderLabel(addr: Address): string {
  return addr.name.trim() || addr.address.trim() || t("common.noSender");
}

/**
 * getSenderInitials returns up to two initials for the sender avatar: the
 * first and last word of the display name, or of the address local part.
 * Splits by code point so accented letters and emoji stay whole; "?" when
 * there is no sender.
 */
export function getSenderInitials(addr: Address): string {
  const source = addr.name.trim() || addr.address.trim().split("@")[0] || "";
  const words = source.split(/[\s._+-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = words[0];
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  const initials = [first, last]
    .map((w) => (w ? (Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "") : ""))
    .join("");
  return initials ? initials.toLocaleUpperCase() : "?";
}

export const PROJECT_COLORS: ReadonlyArray<ProjectColor> = [
  "slate",
  "red",
  "orange",
  "amber",
  "lime",
  "green",
  "teal",
  "cyan",
  "blue",
  "violet",
  "fuchsia",
  "pink",
];

export const PROJECT_COLOR_DOT_CLASS: Record<ProjectColor, string> = {
  slate: "bg-[var(--project-slate)]",
  red: "bg-[var(--project-red)]",
  orange: "bg-[var(--project-orange)]",
  amber: "bg-[var(--project-amber)]",
  lime: "bg-[var(--project-lime)]",
  green: "bg-[var(--project-green)]",
  teal: "bg-[var(--project-teal)]",
  cyan: "bg-[var(--project-cyan)]",
  blue: "bg-[var(--project-blue)]",
  violet: "bg-[var(--project-violet)]",
  fuchsia: "bg-[var(--project-fuchsia)]",
  pink: "bg-[var(--project-pink)]",
};

export function isRasterImageMime(contentType: string): boolean {
  const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    normalized === "image/png" ||
    normalized === "image/jpeg" ||
    normalized === "image/gif" ||
    normalized === "image/webp"
  );
}
