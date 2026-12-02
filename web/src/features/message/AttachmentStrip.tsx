import { Download, Eye, Paperclip } from "lucide-react";
import {
  attachmentUrl,
  getAttachmentIcon,
  getAttachmentKind,
  isPdfMime,
} from "@/features/message/attachments";
import type { AttachmentSummary } from "@/lib/api";
import { formatBytes, formatCount, isRasterImageMime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";

export interface AttachmentStripProps {
  projectSlug: string;
  messageId: string;
  attachments: ReadonlyArray<AttachmentSummary>;
  inlinePdfEnabled?: boolean;
  onPreviewPdf?: (attachment: AttachmentSummary) => void;
}

/**
 * AttachmentStrip shows one compact card per attachment below the Preview and
 * Text views (FR-072, docs/UI.md 3.5). Parts the HTML preview already shows
 * through cid: (`referenced_by_html`) stay in the Attachments tab only.
 * Thumbnails use `?inline=1`, which the server honours only for allowlisted
 * raster images (FR-074). When `inlinePdfEnabled` is true (ADR 0009), PDF cards
 * render as split cards (a Preview button and a sibling Download link, with no
 * nested interactive elements).
 */
export function AttachmentStrip({
  projectSlug,
  messageId,
  attachments,
  inlinePdfEnabled = false,
  onPreviewPdf,
}: AttachmentStripProps) {
  const { t, tp } = useI18n();
  const items = attachments.filter((att) => !att.referenced_by_html);
  if (items.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={t("message.attachments.downloadsAria")}
      data-testid="attachment-strip"
      className="shrink-0 border-t border-border bg-surface px-4 pt-2.5 pb-3"
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Paperclip className="size-3.5" aria-hidden="true" />
        <span>
          {tp("message.attachments.count", items.length, { count: formatCount(items.length) })}
        </span>
      </div>
      <ul className="-m-1 flex max-h-36 flex-wrap gap-2 overflow-y-auto p-1">
        {items.map((att) => {
          const Icon = getAttachmentIcon(att.content_type);
          const url = attachmentUrl(projectSlug, messageId, att.id);
          const filename = att.filename || `attachment-${att.id}`;
          const size = formatBytes(att.size_bytes);
          const canPreviewPdf = inlinePdfEnabled && isPdfMime(att.content_type) && onPreviewPdf;

          if (canPreviewPdf) {
            return (
              <li key={att.id}>
                <div
                  data-kind="pdf"
                  className="flex w-56 items-stretch overflow-hidden rounded-md border border-border bg-surface transition-colors hover:border-input"
                >
                  <button
                    type="button"
                    onClick={() => onPreviewPdf(att)}
                    title={t("message.attachments.previewTitle", { filename })}
                    className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 p-2 text-left transition-colors hover:bg-muted focus-visible:-outline-offset-2"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    {/* Accessible name "Preview <filename> <size>" contains the visible text (WCAG 2.5.3). */}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-foreground">
                        <span className="sr-only">{t("message.attachments.preview")}</span>{" "}
                        {filename}
                      </span>{" "}
                      <span className="block text-[11px] tabular-nums text-muted-foreground">
                        {size}
                      </span>
                    </span>
                    <Eye
                      className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                      aria-hidden="true"
                    />
                  </button>
                  <a
                    href={url}
                    download={filename}
                    aria-label={t("message.attachments.downloadTitle", { filename })}
                    title={t("message.attachments.downloadTitle", { filename })}
                    className="flex shrink-0 items-center justify-center border-l border-border px-2.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:-outline-offset-2"
                  >
                    <Download className="size-3.5" aria-hidden="true" />
                  </a>
                </div>
              </li>
            );
          }

          return (
            <li key={att.id}>
              <a
                href={url}
                download={filename}
                title={filename}
                data-kind={getAttachmentKind(att.content_type)}
                className="group flex w-56 items-center gap-2.5 rounded-md border border-border bg-surface p-2 text-left transition-colors hover:border-input hover:bg-muted"
              >
                {isRasterImageMime(att.content_type) ? (
                  <img
                    src={`${url}?inline=1`}
                    alt=""
                    loading="lazy"
                    className="size-9 shrink-0 rounded-sm border border-border bg-muted object-cover"
                  />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                )}
                {/* Accessible name "Download <filename> <size>" contains the visible text (WCAG 2.5.3). */}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-foreground">
                    <span className="sr-only">{t("message.attachments.download")}</span> {filename}
                  </span>{" "}
                  <span className="block text-[11px] tabular-nums text-muted-foreground">
                    {size}
                  </span>
                </span>
                <Download
                  className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                  aria-hidden="true"
                />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
