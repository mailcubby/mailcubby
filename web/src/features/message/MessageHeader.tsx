import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Link2,
  Mail,
  MailOpen,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TagPickerPopover } from "@/features/inbox/TagPickerPopover";
import type { Address, MessageDetail, ProjectRole, TagSummary } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import {
  formatAddress,
  formatBytes,
  formatExactTimestamp,
  formatRelativeTime,
  getSenderInitials,
  PROJECT_COLOR_DOT_CLASS,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useClock24hPreference } from "@/lib/preferences";
import { cn } from "@/lib/utils";

export interface MessageHeaderProps {
  projectSlug: string;
  projectRole: ProjectRole;
  hideTechnical: boolean;
  projectTags: ReadonlyArray<TagSummary>;
  message: MessageDetail;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onToggleSeen: () => void;
  onUpdateTags: (nextTags: string[]) => void;
  onDelete: () => void;
  isUpdatingSeen: boolean;
  isUpdatingTags: boolean;
  tagEditorOpen: boolean;
  onTagEditorOpenChange: (open: boolean) => void;
}

function AddressList({ label, addresses }: { label: string; addresses: ReadonlyArray<Address> }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  if (addresses.length === 0) {
    return null;
  }

  const visible = (expanded ? addresses : addresses.slice(0, 3)).map((addr, order) => ({
    key: `${addr.address}|${addr.name}|${order}`,
    addr,
  }));
  const hiddenCount = addresses.length - visible.length;

  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[13px]">
      <span className="w-9 shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {visible.map(({ key, addr }) => {
          const text = formatAddress(addr);
          const copyValue = addr.address || addr.name;
          return (
            <button
              key={key}
              type="button"
              onClick={() => void copyToClipboard(copyValue, t("message.header.copyAddressLabel"))}
              title={t("message.header.copyValueTitle", { value: copyValue })}
              className="max-w-full cursor-pointer truncate rounded-sm px-1 py-0.5 text-left text-foreground hover:bg-muted"
            >
              {text}
            </button>
          );
        })}
        {hiddenCount > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="cursor-pointer rounded-sm px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-muted"
          >
            +{hiddenCount}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function MessageHeader({
  projectSlug,
  projectRole,
  hideTechnical,
  projectTags,
  message,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onToggleSeen,
  onUpdateTags,
  onDelete,
  isUpdatingSeen,
  isUpdatingTags,
  tagEditorOpen,
  onTagEditorOpenChange,
}: MessageHeaderProps) {
  const { t } = useI18n();
  const [clock24h] = useClock24hPreference();

  const isViewer = projectRole === "viewer";
  const canEditTags = !isViewer;
  const tagColorByLower = useMemo(() => {
    const map = new Map<string, string>();
    for (const tag of projectTags) {
      map.set(
        tag.name.toLowerCase(),
        PROJECT_COLOR_DOT_CLASS[tag.color] ?? PROJECT_COLOR_DOT_CLASS.slate,
      );
    }
    return map;
  }, [projectTags]);

  const handleToggleTag = (tagName: string) => {
    const targetLower = tagName.toLowerCase();
    const exists = message.tags.some((tag) => tag.toLowerCase() === targetLower);
    const next = exists
      ? message.tags.filter((tag) => tag.toLowerCase() !== targetLower)
      : [...message.tags, tagName];
    onUpdateTags(next);
  };

  const subject = message.subject.trim() || t("common.noSubject");
  const relative = formatRelativeTime(message.received_at, new Date(), clock24h);
  const exact = formatExactTimestamp(message.received_at, clock24h).combined;
  const emlHref = `/api/v1/projects/${encodeURIComponent(projectSlug)}/messages/${encodeURIComponent(message.id)}/eml`;

  return (
    <header className="flex shrink-0 flex-col gap-3 border-b border-border bg-surface px-4 pt-4 pb-3.5 sm:px-6">
      {/* In a narrow pane the actions wrap under the subject instead of squeezing it. */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-48 flex-1">
          <button
            type="button"
            onClick={() => void copyToClipboard(subject, t("message.header.copySubjectLabel"))}
            title={t("message.header.copySubjectTitle")}
            className="group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left hover:text-accent"
          >
            <h2 className="truncate text-lg leading-[26px] font-semibold tracking-[-0.01em] text-foreground group-hover:text-accent">
              {subject}
            </h2>
            <Copy
              className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("message.header.previousMessage")}
            title={t("message.header.previousMessageTitle")}
            disabled={!hasPrevious}
            onClick={onPrevious}
            className="size-7"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("message.header.nextMessage")}
            title={t("message.header.nextMessageTitle")}
            disabled={!hasNext}
            onClick={onNext}
            className="size-7"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>

          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

          {!isViewer ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={
                message.seen ? t("message.header.markUnread") : t("message.header.markRead")
              }
              title={
                message.seen
                  ? t("message.header.markUnreadTitle")
                  : t("message.header.markReadTitle")
              }
              disabled={isUpdatingSeen}
              onClick={onToggleSeen}
              className="size-7"
            >
              {message.seen ? (
                <Mail className="size-3.5" aria-hidden="true" />
              ) : (
                <MailOpen className="size-3.5" aria-hidden="true" />
              )}
            </Button>
          ) : null}

          {!hideTechnical ? (
            <a
              href={emlHref}
              download
              aria-label={t("message.downloadEml")}
              title={t("message.downloadEml")}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Download className="size-3.5" aria-hidden="true" />
            </a>
          ) : null}

          <Button
            variant="ghost"
            size="icon"
            aria-label={t("message.header.copyLink")}
            title={t("message.header.copyLink")}
            onClick={() =>
              void copyToClipboard(window.location.href, t("message.header.copyLinkLabel"))
            }
            className="size-7"
          >
            <Link2 className="size-3.5" aria-hidden="true" />
          </Button>

          {message.render_url ? (
            <a
              href={message.render_url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("message.header.openPreviewWindow")}
              title={t("message.header.openPreviewWindow")}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          ) : null}

          {!isViewer ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("message.header.deleteMessage")}
              title={t("message.header.deleteMessageTitle")}
              onClick={onDelete}
              className="size-7 text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground select-none"
        >
          {getSenderInitials(message.from)}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-baseline gap-x-1.5 text-[13px]">
            <span className="w-9 shrink-0 text-xs text-muted-foreground">
              {t("message.header.from")}
            </span>
            <button
              type="button"
              onClick={() =>
                void copyToClipboard(
                  message.from.address || message.from.name,
                  t("message.header.copySenderLabel"),
                )
              }
              title={t("message.header.copyValueTitle", {
                value: message.from.address || message.from.name,
              })}
              className="max-w-full cursor-pointer truncate rounded-sm px-1 py-0.5 text-left font-medium text-foreground hover:bg-muted"
            >
              {formatAddress(message.from)}
            </button>
          </div>
          <AddressList label={t("message.header.to")} addresses={message.to} />
          <AddressList label={t("message.header.cc")} addresses={message.cc} />
          <AddressList label={t("message.header.bcc")} addresses={message.bcc} />
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground tabular-nums">
          <span title={exact}>{relative}</span>
          <span>{formatBytes(message.size_bytes)}</span>
        </div>
      </div>

      {(!isViewer && message.credential_label) || message.tags.length > 0 || canEditTags ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {!isViewer && message.credential_label ? (
            <Badge variant="neutral" title={t("message.header.credentialTitle")}>
              <KeyRound className="size-3 shrink-0" aria-hidden="true" />
              {t("message.header.viaCredential", { label: message.credential_label })}
            </Badge>
          ) : null}
          {message.tags.map((tag) => {
            const dot = tagColorByLower.get(tag.toLowerCase()) ?? PROJECT_COLOR_DOT_CLASS.slate;
            return (
              <Badge key={tag} variant="neutral" className="gap-1.5 pr-1">
                <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden="true" />
                <span>{tag}</span>
                {canEditTags ? (
                  <button
                    type="button"
                    aria-label={t("message.header.removeTagAria", { tag })}
                    disabled={isUpdatingTags}
                    onClick={() => handleToggleTag(tag)}
                    className="inline-flex size-3.5 cursor-pointer items-center justify-center rounded-xs text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                ) : null}
              </Badge>
            );
          })}
          {canEditTags ? (
            <TagPickerPopover
              mode="message"
              open={tagEditorOpen}
              onOpenChange={onTagEditorOpenChange}
              projectTags={projectTags}
              selectedTags={message.tags}
              disabled={isUpdatingTags}
              onToggleTag={handleToggleTag}
              triggerLabel={
                message.tags.length > 0 ? t("message.header.editTags") : t("message.header.addTag")
              }
              triggerTitle={t("message.header.editTagsTitle")}
              triggerClassName="h-6 rounded-full border-dashed px-2.5"
            />
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
