import { useQuery } from "@tanstack/react-query";
import { Image, ImageOff, Monitor, Moon, RotateCw, Smartphone, Sun, Tablet } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { MessageDetail } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSingleKeyShortcutsPreference } from "@/lib/preferences";
import { metaQueryOptions } from "@/lib/queries";
import { type KeyShortcutBinding, useKeyShortcuts } from "@/lib/shortcuts";
import { usePersistentState } from "@/lib/usePersistentState";
import { cn } from "@/lib/utils";

type DeviceKind = "desktop" | "tablet" | "mobile";
type ZoomOption = "fit" | 50 | 75 | 100 | 125 | 150 | 200;

const DEVICE_ORDER: ReadonlyArray<DeviceKind> = ["desktop", "tablet", "mobile"];

function isDeviceKind(value: unknown): value is DeviceKind {
  return value === "desktop" || value === "tablet" || value === "mobile";
}

const DEVICE_DIMENSIONS: Record<
  Exclude<DeviceKind, "desktop">,
  { width: number; height: number }
> = {
  tablet: { width: 768, height: 1024 },
  mobile: { width: 375, height: 667 },
};

const ZOOM_VALUES: ReadonlyArray<ZoomOption> = ["fit", 50, 75, 100, 125, 150, 200];

export interface PreviewTabProps {
  message: MessageDetail;
}

export function PreviewTab({ message }: PreviewTabProps) {
  const { t, tp } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  const [singleKeyEnabled] = useSingleKeyShortcutsPreference();
  const [device, setDevice] = usePersistentState<DeviceKind>(
    "preview-device",
    "desktop",
    isDeviceKind,
  );
  const [rotated, setRotated] = useState(false);
  const [zoom, setZoom] = useState<ZoomOption>("fit");
  const [emailDarkMode, setEmailDarkMode] = useState(false);
  // Remote images opt-in is strictly per-message and never persisted (UI 4 item 9).
  const [loadRemoteImages, setLoadRemoteImages] = useState(false);

  const remoteImagesPolicy = meta?.features.remote_images ?? "opt-in";
  const allowRemoteToggle = remoteImagesPolicy === "opt-in";

  const previewShortcuts = useMemo<KeyShortcutBinding[]>(
    () => [
      {
        keys: "d",
        enabled: Boolean(message.render_url),
        handler: () => {
          setDevice((prev) => {
            const next =
              DEVICE_ORDER[(DEVICE_ORDER.indexOf(prev) + 1) % DEVICE_ORDER.length] ?? "desktop";
            if (next === "desktop") {
              setRotated(false);
            }
            return next;
          });
        },
      },
      {
        keys: "i",
        enabled:
          Boolean(message.render_url) && allowRemoteToggle && message.remote_resource_count > 0,
        handler: () => {
          setLoadRemoteImages((prev) => !prev);
        },
      },
    ],
    [message.render_url, message.remote_resource_count, allowRemoteToggle, setDevice],
  );

  useKeyShortcuts(previewShortcuts, { singleKeyEnabled });

  if (!message.render_url) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {t("message.noHtmlPart")}
      </div>
    );
  }

  const iframeSrc =
    allowRemoteToggle && loadRemoteImages ? `${message.render_url}?images=1` : message.render_url;

  const subject = message.subject.trim() || t("common.noSubject");
  const baseDims = device === "desktop" ? null : DEVICE_DIMENSIONS[device];
  const frameWidth = baseDims ? (rotated ? baseDims.height : baseDims.width) : null;
  const frameHeight = baseDims ? (rotated ? baseDims.width : baseDims.height) : null;
  const scale = zoom === "fit" ? 1 : zoom / 100;
  const iframeTitle = t("message.preview.iframeTitle", { subject });

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* The toolbar sits on the canvas, below and quieter than the tabs (UI.md 3.5). */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <fieldset
            aria-label={t("message.preview.deviceSizeAria")}
            className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5"
          >
            <legend className="sr-only">{t("message.preview.deviceSizeAria")}</legend>
            {(
              [
                { value: "desktop", label: t("message.preview.deviceDesktop"), Icon: Monitor },
                { value: "tablet", label: t("message.preview.deviceTablet"), Icon: Tablet },
                { value: "mobile", label: t("message.preview.deviceMobile"), Icon: Smartphone },
              ] as const
            ).map(({ value, label, Icon }) => (
              <button
                key={value}
                type="button"
                aria-pressed={device === value}
                aria-label={label}
                title={label}
                onClick={() => {
                  setDevice(value);
                  if (value === "desktop") {
                    setRotated(false);
                  }
                }}
                className={cn(
                  "inline-flex h-6 min-w-6 cursor-pointer items-center justify-center gap-1 rounded-sm px-2 text-xs transition-colors",
                  device === value
                    ? "bg-surface font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            ))}
          </fieldset>

          {device !== "desktop" ? (
            <Button
              variant={rotated ? "secondary" : "ghost"}
              size="xs"
              aria-label={t("message.preview.rotateDeviceAria")}
              aria-pressed={rotated}
              title={t("message.preview.rotateViewportTitle")}
              onClick={() => setRotated((prev) => !prev)}
            >
              <RotateCw className="size-3" aria-hidden="true" />
              <span className="tabular-nums">
                {frameWidth}×{frameHeight}
              </span>
            </Button>
          ) : null}

          <label className="inline-flex items-center gap-1 text-muted-foreground">
            <span className="sr-only">{t("message.preview.zoomLevelLabel")}</span>
            <select
              aria-label={t("message.preview.zoomAria")}
              value={String(zoom)}
              onChange={(e) => {
                const raw = e.target.value;
                setZoom(raw === "fit" ? "fit" : (Number(raw) as ZoomOption));
              }}
              className="h-7 cursor-pointer rounded-md border border-input bg-surface px-2 text-xs text-foreground"
            >
              {ZOOM_VALUES.map((opt) => (
                <option key={String(opt)} value={String(opt)}>
                  {opt === "fit" ? t("message.preview.zoomFit") : `${opt}%`}
                </option>
              ))}
            </select>
          </label>

          <Button
            variant={emailDarkMode ? "secondary" : "ghost"}
            size="xs"
            aria-pressed={emailDarkMode}
            onClick={() => setEmailDarkMode((prev) => !prev)}
            title={t("message.preview.emailDarkTitle")}
          >
            {emailDarkMode ? (
              <Moon className="size-3" aria-hidden="true" />
            ) : (
              <Sun className="size-3" aria-hidden="true" />
            )}
            <span>{t("message.preview.emailDark")}</span>
          </Button>
        </div>

        {message.remote_resource_count > 0 ? (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
              {loadRemoteImages ? (
                <Image className="size-3.5 text-accent" aria-hidden="true" />
              ) : (
                <ImageOff className="size-3.5" aria-hidden="true" />
              )}
              {loadRemoteImages
                ? tp("message.preview.remoteImagesShowing", message.remote_resource_count)
                : tp("message.preview.remoteImagesBlocked", message.remote_resource_count)}
            </span>
            {allowRemoteToggle ? (
              <Button
                variant="outline"
                size="xs"
                onClick={() => setLoadRemoteImages((prev) => !prev)}
              >
                {loadRemoteImages
                  ? t("message.preview.blockRemoteImages")
                  : t("message.preview.loadRemoteImages")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pt-2.5 pb-4">
        {device === "desktop" ? (
          <div
            className="h-full w-full overflow-hidden rounded-lg border border-border bg-email-canvas shadow-xs"
            style={
              scale !== 1
                ? {
                    width: `${100 / scale}%`,
                    height: `${100 / scale}%`,
                    transform: `scale(${scale})`,
                    transformOrigin: "top left",
                  }
                : undefined
            }
          >
            <iframe
              title={iframeTitle}
              src={iframeSrc}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              style={{ colorScheme: emailDarkMode ? "dark" : "light" }}
              className={cn(
                "h-full w-full border-0",
                emailDarkMode ? "bg-email-canvas-dark" : "bg-email-canvas",
              )}
            />
          </div>
        ) : (
          <div className="flex min-h-full flex-col items-center justify-start py-2">
            <div className="mb-1.5 text-[11px] font-mono text-muted-foreground tabular-nums">
              {frameWidth} × {frameHeight}px
              {zoom !== "fit" ? ` (${zoom}%)` : ""}
            </div>
            <div
              className="overflow-hidden rounded-lg border border-border bg-email-canvas shadow-sm"
              style={{
                width: `${frameWidth ?? 375}px`,
                height: `${frameHeight ?? 667}px`,
                transform: scale !== 1 ? `scale(${scale})` : undefined,
                transformOrigin: "top center",
              }}
            >
              <iframe
                title={iframeTitle}
                src={iframeSrc}
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                referrerPolicy="no-referrer"
                style={{ colorScheme: emailDarkMode ? "dark" : "light" }}
                className={cn(
                  "h-full w-full border-0",
                  emailDarkMode ? "bg-email-canvas-dark" : "bg-email-canvas",
                )}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
