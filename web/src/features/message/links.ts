import type { BadgeVariant } from "@/components/ui/badge";
import type {
  ExtractedLink,
  LinkCheckResult,
  LinkCheckSummary,
  LinkSource,
  LinkWarning,
} from "@/lib/api";
import { formatCount } from "@/lib/format";
import { t, tp } from "@/lib/i18n";

export interface LinkWarningMeta {
  label: string;
  variant: BadgeVariant;
  description: string;
}

export interface LinkCheckStatusMeta {
  label: string;
  variant: BadgeVariant;
  detail: string | null;
}

const HTTP_SHORT_REASONS: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  410: "Gone",
  429: "Too Many Requests",
  500: "Server Error",
  502: "Bad Gateway",
  503: "Unavailable",
  504: "Gateway Timeout",
};

const secondsFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});

const EXPLICIT_HTTP_AUTHORITY = /^https?:\/\/[^/\\]/i;

function hasAsciiControlOrEdgeWhitespace(value: string): boolean {
  if (value !== value.trim()) {
    return true;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a URL is an explicit http:// or https:// URL with an explicit
 * authority delimiter (preventing same-origin relative navigation like
 * `https:/api/v1/meta` or `http:foo`) and no embedded credentials before
 * allowing it in an external anchor href.
 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  if (!rawUrl || hasAsciiControlOrEdgeWhitespace(rawUrl)) {
    return false;
  }
  if (!EXPLICIT_HTTP_AUTHORITY.test(rawUrl)) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    if (!parsed.hostname) {
      return false;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function canOpenLinkInNewTab(link: Pick<ExtractedLink, "url" | "scheme">): boolean {
  const scheme = link.scheme.toLowerCase();
  return (scheme === "http" || scheme === "https") && isSafeHttpUrl(link.url);
}

export function getLinkSourceLabel(source: LinkSource): string {
  switch (source) {
    case "html":
      return "HTML";
    case "text":
      return t("message.links.sourceText");
    case "header":
      return t("message.links.sourceHeader");
    default:
      return source;
  }
}

export function getLinkWarningMeta(warning: LinkWarning): LinkWarningMeta {
  switch (warning) {
    case "javascript_url":
      return {
        label: t("message.links.warningJavascriptLabel"),
        variant: "destructive",
        description: t("message.links.warningJavascriptDesc"),
      };
    case "data_url":
      return {
        label: t("message.links.warningDataLabel"),
        variant: "destructive",
        description: t("message.links.warningDataDesc"),
      };
    case "credentials_in_url":
      return {
        label: t("message.links.warningCredentialsLabel"),
        variant: "destructive",
        description: t("message.links.warningCredentialsDesc"),
      };
    case "http_insecure":
      return {
        label: t("message.links.warningInsecureHttpLabel"),
        variant: "warning",
        description: t("message.links.warningInsecureHttpDesc"),
      };
    case "missing_href":
      return {
        label: t("message.links.warningMissingHrefLabel"),
        variant: "warning",
        description: t("message.links.warningMissingHrefDesc"),
      };
    default:
      return {
        label: warning,
        variant: "warning",
        description: warning,
      };
  }
}

function shortHttpReason(code: number, fallback: string): string {
  return HTTP_SHORT_REASONS[code] ?? fallback;
}

function getBlockedLabel(errorCode: string | null): string {
  switch (errorCode) {
    case "blocked_ip":
      return t("message.links.blockedPrivateIp");
    case "blocked_host":
      return t("message.links.blockedLocalHost");
    case "blocked_port":
      return t("message.links.blockedPort");
    case "credentials_in_url":
      return t("message.links.blockedCredentials");
    case "blocked_scheme":
      return t("message.links.blockedScheme");
    case "invalid_url":
      return t("message.links.blockedInvalidUrl");
    default:
      return t("message.links.blocked");
  }
}

export function getLinkCheckStatusMeta(result: LinkCheckResult): LinkCheckStatusMeta {
  const finalDiffers =
    result.final_url !== null && result.final_url !== "" && result.final_url !== result.url;

  switch (result.status) {
    case "ok": {
      const label =
        result.status_code !== null
          ? `${result.status_code} ${shortHttpReason(result.status_code, "OK")}`
          : "OK";
      return { label, variant: "success", detail: null };
    }
    case "redirect": {
      let label: string;
      if (result.redirect_count > 0 && result.status_code !== null) {
        label = tp("message.links.statusRedirectCount", result.redirect_count, {
          code: result.status_code,
          count: formatCount(result.redirect_count),
        });
      } else if (result.status_code !== null) {
        label = t("message.links.statusCodeRedirect", { code: result.status_code });
      } else {
        label = t("message.links.statusRedirect");
      }
      return {
        label,
        variant: "info",
        detail: finalDiffers ? result.final_url : null,
      };
    }
    case "client_error": {
      const label =
        result.status_code !== null
          ? `${result.status_code} ${shortHttpReason(result.status_code, t("message.links.statusClientError"))}`
          : t("message.links.status4xxError");
      return {
        label,
        variant: "destructive",
        detail: finalDiffers ? result.final_url : null,
      };
    }
    case "server_error": {
      const label =
        result.status_code !== null
          ? `${result.status_code} ${shortHttpReason(result.status_code, t("message.links.statusServerError"))}`
          : t("message.links.status5xxError");
      return {
        label,
        variant: "destructive",
        detail: finalDiffers ? result.final_url : null,
      };
    }
    case "blocked":
      return {
        label: getBlockedLabel(result.error_code),
        variant: "warning",
        detail: result.error,
      };
    case "timeout":
      return {
        label: t("message.links.statusTimeout"),
        variant: "warning",
        detail: result.error,
      };
    case "dns_error":
      return {
        label: t("message.links.statusDnsError"),
        variant: "destructive",
        detail: result.error,
      };
    case "tls_error":
      return {
        label: t("message.links.statusTlsError"),
        variant: "destructive",
        detail: result.error,
      };
    case "too_many_redirects":
      return {
        label: t("message.links.statusTooManyRedirects"),
        variant: "warning",
        detail: result.error,
      };
    case "skipped_limit":
      return {
        label: t("message.links.statusSkippedLimit"),
        variant: "neutral",
        detail: result.error,
      };
    default:
      return {
        label: t("message.links.statusNetworkError"),
        variant: "destructive",
        detail: result.error,
      };
  }
}

/**
 * Aggregates checked link results using the same bucket classification as
 * internal/linkcheck/checker.go summarizeResults.
 */
export function summarizeCheckResults(results: ReadonlyArray<LinkCheckResult>): LinkCheckSummary {
  let ok = 0;
  let redirect = 0;
  let broken = 0;
  let blocked = 0;
  let error = 0;
  let skipped = 0;

  for (const r of results) {
    switch (r.status) {
      case "ok":
        ok += 1;
        break;
      case "redirect":
        redirect += 1;
        break;
      case "client_error":
      case "server_error":
        broken += 1;
        break;
      case "blocked":
        blocked += 1;
        break;
      case "skipped_limit":
        skipped += 1;
        break;
      default:
        error += 1;
        break;
    }
  }

  return {
    total: results.length,
    ok,
    redirect,
    broken,
    blocked,
    error,
    skipped,
  };
}

export function formatCheckAnnouncement(
  results: ReadonlyArray<LinkCheckResult>,
  scope: "all" | "single",
): string {
  if (results.length === 0) {
    return t("message.links.announceNoneCheckable");
  }
  if (scope === "single" && results.length === 1) {
    const first = results[0];
    if (first) {
      const meta = getLinkCheckStatusMeta(first);
      return t("message.links.announceSingleComplete", { status: meta.label });
    }
  }

  const s = summarizeCheckResults(results);
  const parts: string[] = [];
  if (s.ok > 0) {
    parts.push(t("message.links.summaryOk", { count: formatCount(s.ok) }));
  }
  if (s.redirect > 0) {
    parts.push(tp("message.links.summaryRedirect", s.redirect, { count: formatCount(s.redirect) }));
  }
  if (s.broken > 0) {
    parts.push(t("message.links.summaryBroken", { count: formatCount(s.broken) }));
  }
  if (s.blocked > 0) {
    parts.push(t("message.links.summaryBlocked", { count: formatCount(s.blocked) }));
  }
  if (s.error > 0) {
    parts.push(tp("message.links.summaryError", s.error, { count: formatCount(s.error) }));
  }
  if (s.skipped > 0) {
    parts.push(t("message.links.summarySkipped", { count: formatCount(s.skipped) }));
  }
  return tp("message.links.announceSummary", s.total, {
    count: formatCount(s.total),
    breakdown: parts.join(", "),
  });
}

export function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "< 1 ms";
  }
  if (durationMs >= 1000) {
    return `${secondsFormatter.format(durationMs / 1000)} s`;
  }
  return `${formatCount(Math.round(durationMs))} ms`;
}
