import { createFileRoute } from "@tanstack/react-router";
import { Mail, SearchX } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { EmptyInboxGuide } from "@/features/inbox/EmptyInboxGuide";
import { useInboxContext } from "@/features/inbox/InboxContext";
import { useI18n } from "@/lib/i18n";

export const Route = createFileRoute("/p/$project/")({
  component: ProjectInboxEmptyPane,
});

const KBD_CLASS =
  "rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] text-foreground";

function ProjectInboxEmptyPane() {
  const { t } = useI18n();
  const { project, effectiveRole, allLoadedCount, isLoadingMessages, invalidateInbox } =
    useInboxContext();

  if (!isLoadingMessages && project.message_count === 0 && allLoadedCount === 0) {
    return (
      <EmptyInboxGuide
        project={project}
        effectiveRole={effectiveRole}
        onSentTest={invalidateInbox}
      />
    );
  }

  // A filtered list with no results: nothing to choose from, so no "choose" hint.
  if (!isLoadingMessages && allLoadedCount === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState
          icon={SearchX}
          title={t("inbox.emptyPane.nothingToShowTitle")}
          description={t("inbox.emptyPane.nothingToShowDescription")}
        />
      </div>
    );
  }

  // Audit V2: viewers get plain language; keyboard hints are for owners and members.
  if (effectiveRole === "viewer") {
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState
          icon={Mail}
          title={t("inbox.emptyPane.noEmailSelectedTitle")}
          description={t("inbox.emptyPane.noEmailSelectedDescription")}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={Mail}
        title={t("inbox.emptyPane.selectMessageTitle")}
        description={t("inbox.emptyPane.selectMessageDescription")}
      >
        <div className="mt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <kbd className={KBD_CLASS}>j</kbd>
            <kbd className={KBD_CLASS}>k</kbd>
            <span>{t("inbox.emptyPane.hintNextPrev")}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className={KBD_CLASS}>⌘K</kbd>
            <span>{t("inbox.emptyPane.hintCommandPalette")}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className={KBD_CLASS}>?</kbd>
            <span>{t("inbox.emptyPane.hintShortcuts")}</span>
          </span>
        </div>
      </EmptyState>
    </div>
  );
}
