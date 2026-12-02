import { useEffect } from "react";

/** Static base favicon path served from web/public/favicon.svg. */
export const DEFAULT_FAVICON_HREF = "/favicon.svg";

/**
 * Studio palette values mirroring web/src/styles/globals.css:
 * --sidebar (#15292b), --sidebar-accent (#5fd4cb), --destructive (#b82b26),
 * and --destructive-foreground (#ffffff, 6.1:1 contrast).
 */
const ICON_BG = "#15292b";
const ICON_STROKE = "#5fd4cb";
const BADGE_BG = "#b82b26";
const BADGE_FG = "#ffffff";
const BADGE_HALO = "#15292b";

const VIEWBOX_SIZE = 32;
const CANVAS_SIZE = 64;
const MAX_BADGE_COUNT = 99;

const INBOX_TRAY_PATH =
  "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z";
const INBOX_DIVIDER_PATH = "M22 12h-6l-2 3h-4l-2-3H2";

export interface FaviconAsset {
  href: string;
  type: "image/png" | "image/svg+xml";
  label: string;
}

interface BadgeGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  fontSize: number;
}

/**
 * Format an unread message count for the favicon badge.
 * Returns an empty string when there are no unread messages, "1".."99" for
 * counts up to 99, and "99+" above that.
 */
export function formatFaviconBadgeLabel(unreadCount: number): string {
  if (!Number.isFinite(unreadCount) || unreadCount <= 0) {
    return "";
  }
  const n = Math.floor(unreadCount);
  if (n <= 0) {
    return "";
  }
  if (n > MAX_BADGE_COUNT) {
    return `${MAX_BADGE_COUNT}+`;
  }
  return String(n);
}

function getBadgeGeometry(label: string): BadgeGeometry {
  const height = 18;
  const y = VIEWBOX_SIZE - height;
  const radius = height / 2;

  if (label.length <= 1) {
    return { x: VIEWBOX_SIZE - 18, y, width: 18, height, radius, fontSize: 13 };
  }
  if (label.length === 2) {
    return { x: VIEWBOX_SIZE - 23, y, width: 23, height, radius, fontSize: 12 };
  }
  return { x: VIEWBOX_SIZE - 28, y, width: 28, height, radius, fontSize: 10.5 };
}

/**
 * Build the 32x32 Mailcubby favicon SVG with an optional unread count badge.
 * Used as the vector fallback when 2D canvas rendering is unavailable.
 */
export function buildFaviconSvg(unreadCount: number): string {
  const label = formatFaviconBadgeLabel(unreadCount);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">`,
    `<rect width="32" height="32" rx="7" fill="${ICON_BG}" />`,
    `<g transform="translate(6 6) scale(0.833333)" stroke="${ICON_STROKE}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">`,
    `<path d="${INBOX_DIVIDER_PATH}" />`,
    `<path d="${INBOX_TRAY_PATH}" />`,
    `</g>`,
  ];

  if (label) {
    const { x, y, width, height, radius, fontSize } = getBadgeGeometry(label);
    const cx = x + width / 2;
    const cy = y + height / 2 + 0.4;
    parts.push(
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${BADGE_BG}" stroke="${BADGE_HALO}" stroke-width="2.5" paint-order="stroke" />`,
      `<text x="${cx}" y="${cy}" fill="${BADGE_FG}" font-family="system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" font-size="${fontSize}" font-weight="700" text-anchor="middle" dominant-baseline="central">${label}</text>`,
    );
  }

  parts.push("</svg>");
  return parts.join("");
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function drawCanvasFavicon(ctx: CanvasRenderingContext2D, label: string): void {
  const scale = CANVAS_SIZE / VIEWBOX_SIZE;
  ctx.save();
  ctx.scale(scale, scale);

  // Base rounded square; clip subsequent drawing so the badge halo never
  // protrudes past the outer corner arcs.
  traceRoundedRect(ctx, 0, 0, VIEWBOX_SIZE, VIEWBOX_SIZE, 7);
  ctx.fillStyle = ICON_BG;
  ctx.fill();
  ctx.clip();

  // Centered Studio Inbox mark.
  ctx.save();
  ctx.translate(6, 6);
  ctx.scale(20 / 24, 20 / 24);
  ctx.strokeStyle = ICON_STROKE;
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (typeof Path2D === "function") {
    ctx.stroke(new Path2D(INBOX_DIVIDER_PATH));
    ctx.stroke(new Path2D(INBOX_TRAY_PATH));
  } else {
    ctx.beginPath();
    ctx.moveTo(22, 12);
    ctx.lineTo(16, 12);
    ctx.lineTo(14, 15);
    ctx.lineTo(10, 15);
    ctx.lineTo(8, 12);
    ctx.lineTo(2, 12);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(5.45, 5.11);
    ctx.lineTo(2, 12);
    ctx.lineTo(2, 18);
    ctx.quadraticCurveTo(2, 20, 4, 20);
    ctx.lineTo(20, 20);
    ctx.quadraticCurveTo(22, 20, 22, 18);
    ctx.lineTo(22, 12);
    ctx.lineTo(18.55, 5.11);
    ctx.quadraticCurveTo(17.9, 4, 16.76, 4);
    ctx.lineTo(7.24, 4);
    ctx.quadraticCurveTo(6.1, 4, 5.45, 5.11);
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();

  // Unread badge pill in bottom-right corner.
  const { x, y, width, height, radius, fontSize } = getBadgeGeometry(label);
  traceRoundedRect(ctx, x, y, width, height, radius);
  // Stroke first so the halo sits outside the red pill without shrinking its fill.
  ctx.strokeStyle = BADGE_HALO;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = BADGE_BG;
  ctx.fill();

  ctx.fillStyle = BADGE_FG;
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + width / 2, y + height / 2 + 0.5);

  ctx.restore();
}

/**
 * Render the favicon href and MIME type for an unread count.
 * Uses a 64x64 PNG data URL via Canvas when available (broad browser support,
 * including Safari dynamic tab favicon updates) and falls back to an inline SVG
 * data URL otherwise.
 */
export function renderFaviconAsset(unreadCount: number, doc?: Document): FaviconAsset {
  const label = formatFaviconBadgeLabel(unreadCount);
  if (!label) {
    return { href: DEFAULT_FAVICON_HREF, type: "image/svg+xml", label: "" };
  }

  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (targetDoc) {
    try {
      const canvas = targetDoc.createElement("canvas");
      canvas.width = CANVAS_SIZE;
      canvas.height = CANVAS_SIZE;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        drawCanvasFavicon(ctx, label);
        const dataUrl = canvas.toDataURL("image/png");
        if (dataUrl.startsWith("data:image/png")) {
          return { href: dataUrl, type: "image/png", label };
        }
      }
    } catch {
      // Fall through to SVG data URL when canvas is unavailable or restricted.
    }
  }

  const svg = buildFaviconSvg(unreadCount);
  return {
    href: `data:image/svg+xml,${encodeURIComponent(svg)}`,
    type: "image/svg+xml",
    label,
  };
}

/**
 * Update the page's `<link rel="icon">` element to show the given unread count,
 * or restore `/favicon.svg` when the count is zero.
 *
 * Replaces the `<link>` node rather than mutating `href` in place so WebKit /
 * Safari reliably re-evaluates the dynamic tab icon, and deduplicates any
 * extra `link[rel~="icon"]` nodes (e.g. `shortcut icon`).
 */
export function setFaviconUnreadCount(unreadCount: number, doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!targetDoc?.head) {
    return;
  }

  const label = formatFaviconBadgeLabel(unreadCount);
  const existingLinks = Array.from(
    targetDoc.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'),
  );
  const first = existingLinks[0];

  if (existingLinks.length === 1 && first) {
    const currentBadge = first.dataset.unreadBadge ?? "";
    if (
      currentBadge === label &&
      (label !== "" || first.getAttribute("href") === DEFAULT_FAVICON_HREF)
    ) {
      return;
    }
  }

  const asset = renderFaviconAsset(unreadCount, targetDoc);
  const nextLink = targetDoc.createElement("link");
  nextLink.rel = "icon";
  nextLink.type = asset.type;
  nextLink.href = asset.href;
  if (asset.label) {
    nextLink.dataset.unreadBadge = asset.label;
  }

  if (first) {
    first.replaceWith(nextLink);
    for (let i = 1; i < existingLinks.length; i += 1) {
      existingLinks[i]?.remove();
    }
  } else {
    targetDoc.head.appendChild(nextLink);
  }
}

/**
 * Sync the browser tab favicon badge with an unread message count, restoring
 * the static base favicon when the count drops to zero or the view unmounts.
 */
export function useFaviconBadge(unreadCount: number | undefined): void {
  const normalized = unreadCount ?? 0;

  useEffect(() => {
    setFaviconUnreadCount(normalized);
  }, [normalized]);

  useEffect(() => {
    return () => {
      setFaviconUnreadCount(0);
    };
  }, []);
}
