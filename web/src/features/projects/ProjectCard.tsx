import { Link } from "@tanstack/react-router";
import { RoleBadge } from "@/components/RoleBadge";
import { Badge } from "@/components/ui/badge";
import { Sparkline } from "@/features/projects/Sparkline";
import type { ProjectSummary } from "@/lib/api";
import {
  formatBytes,
  formatCount,
  formatExactTimestamp,
  formatRelativeTime,
  PROJECT_COLOR_DOT_CLASS,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface ProjectCardProps {
  project: ProjectSummary;
  viewMode: "grid" | "list";
  now: Date;
  hour24?: boolean;
  highlighted?: boolean;
  linkRef?: (el: HTMLAnchorElement | null) => void;
}

export function ProjectCard({
  project,
  viewMode,
  now,
  hour24 = true,
  highlighted = false,
  linkRef,
}: ProjectCardProps) {
  const { t, tp } = useI18n();
  const dotClass = PROJECT_COLOR_DOT_CLASS[project.color] ?? PROJECT_COLOR_DOT_CLASS.slate;
  const lastRelative = project.last_message_at
    ? formatRelativeTime(project.last_message_at, now, hour24)
    : null;
  const lastExact = project.last_message_at
    ? formatExactTimestamp(project.last_message_at, hour24).combined
    : undefined;

  if (viewMode === "list") {
    return (
      <Link
        ref={linkRef}
        to="/p/$project"
        params={{ project: project.slug }}
        className={cn(
          "group flex items-center justify-between gap-4 rounded-md border border-border bg-surface px-3.5 py-2.5 transition-colors duration-150 hover:border-foreground/25 hover:bg-muted/40",
          highlighted && "arrival-highlight",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={cn("size-2.5 shrink-0 rounded-full", dotClass)} aria-hidden="true" />
          <span className="truncate text-[13px] font-medium text-foreground">{project.name}</span>
          <span className="hidden truncate font-mono text-xs text-muted-foreground sm:inline">
            {project.slug}
          </span>
          <RoleBadge role={project.role} className="hidden md:inline-flex" />
        </div>

        <div className="flex shrink-0 items-center gap-4 text-xs text-muted-foreground tabular-nums">
          {project.unread_count > 0 ? (
            <Badge
              variant="primary"
              aria-label={t("projects.card.unread", { count: project.unread_count })}
            >
              {t("projects.card.unread", { count: formatCount(project.unread_count) })}
            </Badge>
          ) : null}
          <span className="w-16 text-right">
            {t("projects.card.msgShort", { count: formatCount(project.message_count) })}
          </span>
          <span className="hidden w-16 text-right sm:inline">
            {formatBytes(project.size_bytes)}
          </span>
          <span className="hidden w-24 text-right md:inline" title={lastExact}>
            {lastRelative ?? t("projects.card.noMail")}
          </span>
          <Sparkline values={project.sparkline} className="hidden lg:block" />
        </div>
      </Link>
    );
  }

  return (
    <Link
      ref={linkRef}
      to="/p/$project"
      params={{ project: project.slug }}
      className={cn(
        "group flex flex-col justify-between gap-3 rounded-lg border border-border bg-surface p-4 transition-colors duration-150 hover:border-foreground/25 hover:bg-muted/30",
        highlighted && "arrival-highlight",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={cn("size-2.5 shrink-0 rounded-full", dotClass)} aria-hidden="true" />
            <h2 className="truncate text-sm font-semibold text-foreground">{project.name}</h2>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="truncate font-mono text-xs text-muted-foreground">{project.slug}</span>
            <RoleBadge role={project.role} />
          </div>
        </div>
        {project.unread_count > 0 ? (
          <Badge
            variant="primary"
            aria-label={t("projects.card.unread", { count: project.unread_count })}
          >
            {formatCount(project.unread_count)}
          </Badge>
        ) : null}
      </div>

      <div className="flex items-end justify-between gap-3 border-t border-border/70 pt-3">
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums">
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">
              {tp("projects.card.messageCount", project.message_count, {
                count: formatCount(project.message_count),
              })}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(project.size_bytes)}</span>
          </div>
          <span title={lastExact}>
            {lastRelative
              ? lastRelative === t("format.now")
                ? t("projects.card.lastMessageJustNow")
                : t("projects.card.lastMessage", { time: lastRelative })
              : t("projects.card.noMessagesYet")}
          </span>
        </div>
        <Sparkline values={project.sparkline} />
      </div>
    </Link>
  );
}
