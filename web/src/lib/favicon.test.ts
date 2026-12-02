import { render, renderHook } from "@testing-library/react";
import { createElement, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFaviconSvg,
  DEFAULT_FAVICON_HREF,
  formatFaviconBadgeLabel,
  renderFaviconAsset,
  setFaviconUnreadCount,
  useFaviconBadge,
} from "@/lib/favicon";

function createMockCanvasContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
  };
}

describe("formatFaviconBadgeLabel", () => {
  it("returns empty string for zero, negative, fractional below 1, and non-finite numbers", () => {
    expect(formatFaviconBadgeLabel(0)).toBe("");
    expect(formatFaviconBadgeLabel(-3)).toBe("");
    expect(formatFaviconBadgeLabel(0.9)).toBe("");
    expect(formatFaviconBadgeLabel(Number.NaN)).toBe("");
    expect(formatFaviconBadgeLabel(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("formats counts from 1 to 99 and caps higher counts at 99+", () => {
    expect(formatFaviconBadgeLabel(1)).toBe("1");
    expect(formatFaviconBadgeLabel(3.8)).toBe("3");
    expect(formatFaviconBadgeLabel(9)).toBe("9");
    expect(formatFaviconBadgeLabel(42)).toBe("42");
    expect(formatFaviconBadgeLabel(99)).toBe("99");
    expect(formatFaviconBadgeLabel(100)).toBe("99+");
    expect(formatFaviconBadgeLabel(1234)).toBe("99+");
  });
});

describe("buildFaviconSvg", () => {
  it("renders the base Studio icon without a badge when unread count is 0", () => {
    const svg = buildFaviconSvg(0);
    expect(svg).toContain('fill="#15292b"');
    expect(svg).toContain('stroke="#5fd4cb"');
    expect(svg).not.toContain('fill="#b82b26"');
    expect(svg).not.toContain("<text");
  });

  it("scales the badge pill width for 1-digit, 2-digit, and 99+ counts with outer halo paint-order", () => {
    const one = buildFaviconSvg(5);
    expect(one).toContain('fill="#b82b26"');
    expect(one).toContain('paint-order="stroke"');
    expect(one).toContain('stroke-width="2.5"');
    expect(one).toContain('width="18"');
    expect(one).toContain(">5</text>");

    const two = buildFaviconSvg(42);
    expect(two).toContain('width="23"');
    expect(two).toContain(">42</text>");

    const overflow = buildFaviconSvg(250);
    expect(overflow).toContain('width="28"');
    expect(overflow).toContain(">99+</text>");
  });
});

describe("renderFaviconAsset and setFaviconUnreadCount", () => {
  beforeEach(() => {
    document.head.innerHTML = `<link rel="icon" type="image/svg+xml" href="${DEFAULT_FAVICON_HREF}" />`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = "";
  });

  it("falls back to an SVG data URL when 2D canvas is unavailable, throws, or returns an empty data URL", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const empty = renderFaviconAsset(0);
    expect(empty).toEqual({
      href: DEFAULT_FAVICON_HREF,
      type: "image/svg+xml",
      label: "",
    });

    const badged = renderFaviconAsset(7);
    expect(badged.type).toBe("image/svg+xml");
    expect(badged.label).toBe("7");
    expect(badged.href.startsWith("data:image/svg+xml,")).toBe(true);
    expect(decodeURIComponent(badged.href)).toContain(">7</text>");

    // Canvas toDataURL returning "data:," falls back to SVG.
    const mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:,");
    const emptyPngFallback = renderFaviconAsset(8);
    expect(emptyPngFallback.type).toBe("image/svg+xml");
    expect(emptyPngFallback.label).toBe("8");

    // Canvas toDataURL throwing falls back to SVG.
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const thrownFallback = renderFaviconAsset(9);
    expect(thrownFallback.type).toBe("image/svg+xml");
    expect(thrownFallback.label).toBe("9");
  });

  it("renders a PNG data URL and clips to the base square when 2D canvas is available", () => {
    const mockCtx = createMockCanvasContext();

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,QUJD",
    );

    const asset = renderFaviconAsset(12);
    expect(asset).toEqual({
      href: "data:image/png;base64,QUJD",
      type: "image/png",
      label: "12",
    });
    expect(mockCtx.clip).toHaveBeenCalledTimes(1);
    expect(mockCtx.fillText).toHaveBeenCalledWith("12", expect.any(Number), expect.any(Number));
  });

  it("replaces the icon link node, deduplicates shortcut icon links, skips no-ops, and restores /favicon.svg", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    document.head.innerHTML = [
      `<link rel="shortcut icon" href="/old.ico" />`,
      `<link rel="icon" type="image/svg+xml" href="${DEFAULT_FAVICON_HREF}" />`,
      `<link rel="apple-touch-icon" href="/apple.png" />`,
    ].join("");

    const initialFirst = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');

    setFaviconUnreadCount(3);
    const iconLinks = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
    expect(iconLinks).toHaveLength(1);
    const linkAt3 = iconLinks[0];
    expect(linkAt3).not.toBe(initialFirst);
    expect(linkAt3?.dataset.unreadBadge).toBe("3");
    expect(linkAt3?.getAttribute("href")?.startsWith("data:image/svg+xml,")).toBe(true);
    // Unrelated icon relations remain untouched.
    expect(document.querySelector('link[rel="apple-touch-icon"]')).not.toBeNull();

    // 100 and 150 both render "99+" so the second update is a no-op.
    setFaviconUnreadCount(100);
    const linkAt100 = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(linkAt100?.dataset.unreadBadge).toBe("99+");
    const createSpy = vi.spyOn(document, "createElement");
    setFaviconUnreadCount(150);
    expect(createSpy).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')).toBe(linkAt100);

    // Back to 0 replaces the node with the static base favicon.
    setFaviconUnreadCount(0);
    const restored = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(restored).not.toBe(linkAt100);
    expect(restored?.dataset.unreadBadge).toBeUndefined();
    expect(restored?.getAttribute("href")).toBe(DEFAULT_FAVICON_HREF);
    expect(restored?.type).toBe("image/svg+xml");
  });

  it("creates a link[rel=icon] element if missing and is a safe no-op when head is absent", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    document.head.innerHTML = "";

    setFaviconUnreadCount(4);
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(link).not.toBeNull();
    expect(link?.dataset.unreadBadge).toBe("4");

    expect(() => setFaviconUnreadCount(5, { head: null } as unknown as Document)).not.toThrow();
  });
});

function BadgeViewA() {
  useFaviconBadge(3);
  return null;
}

function BadgeViewB() {
  useFaviconBadge(8);
  return null;
}

describe("useFaviconBadge", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    document.head.innerHTML = `<link rel="icon" type="image/svg+xml" href="${DEFAULT_FAVICON_HREF}" />`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = "";
  });

  it("tracks unread count updates without resetting between positive values and resets on unmount", () => {
    const { rerender, unmount } = renderHook(
      ({ count }: { count: number | undefined }) => useFaviconBadge(count),
      { initialProps: { count: 0 as number | undefined } },
    );

    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(
      DEFAULT_FAVICON_HREF,
    );

    rerender({ count: 2 });
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.unreadBadge).toBe(
      "2",
    );

    const createdLinks: HTMLLinkElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === "link") {
        createdLinks.push(el as HTMLLinkElement);
      }
      return el;
    }) as typeof document.createElement);

    rerender({ count: 5 });
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.unreadBadge).toBe(
      "5",
    );
    // Direct 2 -> 5 transition creates one replacement link without flashing /favicon.svg in between.
    expect(createdLinks).toHaveLength(1);
    expect(createdLinks[0]?.getAttribute("href")).not.toBe(DEFAULT_FAVICON_HREF);

    // Transitioning through undefined (e.g. switching projects while the next project loads)
    // clears to the base icon and then sets the next count.
    rerender({ count: undefined });
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(
      DEFAULT_FAVICON_HREF,
    );

    rerender({ count: 1 });
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.unreadBadge).toBe(
      "1",
    );

    unmount();
    const afterUnmount = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(afterUnmount?.dataset.unreadBadge).toBeUndefined();
    expect(afterUnmount?.getAttribute("href")).toBe(DEFAULT_FAVICON_HREF);
  });

  it("preserves the badge across React StrictMode double-invocation and sibling route handoff", () => {
    const { unmount } = renderHook(() => useFaviconBadge(6), { wrapper: StrictMode });
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.unreadBadge).toBe(
      "6",
    );
    unmount();
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(
      DEFAULT_FAVICON_HREF,
    );

    const { rerender, unmount: unmountView } = render(createElement(BadgeViewA));
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.unreadBadge).toBe(
      "3",
    );

    rerender(createElement(BadgeViewB));
    expect(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.unreadBadge).toBe(
      "8",
    );

    unmountView();
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(
      DEFAULT_FAVICON_HREF,
    );
  });
});
