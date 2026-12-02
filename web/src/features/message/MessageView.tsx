import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { AlertCircle, MailX } from "lucide-react";
import {
  type KeyboardEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EmptyState } from "@/components/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useInboxContext } from "@/features/inbox/InboxContext";
import { AttachmentStrip } from "@/features/message/AttachmentStrip";
import { AttachmentsTab } from "@/features/message/AttachmentsTab";
import { HeadersTab } from "@/features/message/HeadersTab";
import { HtmlSourceTab } from "@/features/message/HtmlSourceTab";
import { MessageHeader } from "@/features/message/MessageHeader";
import { PreviewTab } from "@/features/message/PreviewTab";
import { RawTab } from "@/features/message/RawTab";
import { TechTab } from "@/features/message/TechTab";
import { TextTab } from "@/features/message/TextTab";
import { ApiError, type AttachmentSummary, getApiErrorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useMarkReadDelayPreference, useSingleKeyShortcutsPreference } from "@/lib/preferences";
import { messageDetailQueryOptions, metaQueryOptions } from "@/lib/queries";
import { type KeyShortcutBinding, useKeyShortcuts } from "@/lib/shortcuts";
import { usePersistentState } from "@/lib/usePersistentState";
import { cn } from "@/lib/utils";
import { isMessageTab, type MessageTab } from "@/routes/p.$project.m.$messageId";

interface TabDefinition {
  id: MessageTab;
  label: string;
}

interface NetworkInformationLike {
  saveData?: boolean;
}

const NUMBER_KEY_TO_TAB: ReadonlyArray<{ key: string; tab: MessageTab }> = [
  { key: "1", tab: "preview" },
  { key: "2", tab: "text" },
  { key: "3", tab: "source" },
  { key: "4", tab: "headers" },
  { key: "5", tab: "raw" },
  { key: "6", tab: "attachments" },
  { key: "7", tab: "tech" },
  { key: "8", tab: "links" },
  { key: "9", tab: "check" },
];

const prefetchedRenderUrls = new Set<string>();

const PdfPreviewDialog = lazy(() =>
  import("@/features/message/PdfPreviewDialog").then((m) => ({
    default: m.PdfPreviewDialog,
  })),
);

const LinksTab = lazy(() =>
  import("@/features/message/LinksTab").then((m) => ({
    default: m.LinksTab,
  })),
);

const HtmlCheckTab = lazy(() =>
  import("@/features/message/HtmlCheckTab").then((m) => ({
    default: m.HtmlCheckTab,
  })),
);

function LinksTabFallback() {
  return (
    <div aria-busy="true" className="h-full overflow-auto bg-background p-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-52 w-full rounded-lg" />
      </div>
    </div>
  );
}

function HtmlCheckTabFallback() {
  return (
    <div aria-busy="true" className="h-full overflow-auto bg-background p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <Skeleton className="h-28 w-full rounded-lg" />
        <Skeleton className="h-9 w-full rounded-md" />
        <Skeleton className="h-44 w-full rounded-lg" />
      </div>
    </div>
  );
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & { connection?: NetworkInformationLike };
  return Boolean(nav.connection?.saveData);
}

export function MessageView() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { project: projectSlug, messageId } = useParams({ from: "/p/$project/m/$messageId" });
  const search = useSearch({ from: "/p/$project/m/$messageId" });
  const {
    project,
    effectiveRole,
    tags,
    messages,
    deleteMessageWithUndo,
    toggleMessageSeen,
    updateMessageTags,
    isUpdatingSeen,
    isUpdatingTags,
    tagEditorOpen,
    setTagEditorOpen,
  } = useInboxContext();

  const [markReadDelay] = useMarkReadDelayPreference();
  const [singleKeyEnabled] = useSingleKeyShortcutsPreference();
  const [savedTab, setSavedTab] = usePersistentState<MessageTab>(
    "message-tab",
    "preview",
    isMessageTab,
  );
  const autoMarkedRef = useRef<string | null>(null);
  const tabRefs = useRef<Partial<Record<MessageTab, HTMLButtonElement | null>>>({});
  const [previewPdfState, setPreviewPdfState] = useState<{
    messageId: string;
    attachment: AttachmentSummary;
  } | null>(null);
  const [pdfDialogLoaded, setPdfDialogLoaded] = useState(false);

  const { data: meta } = useQuery(metaQueryOptions());
  const inlinePdfEnabled = meta?.features.inline_pdf ?? false;
  const linkCheckEnabled = meta?.features.link_check;
  const instanceMode = meta?.mode;

  const {
    data: message,
    isPending,
    error,
    refetch,
  } = useQuery(messageDetailQueryOptions(projectSlug, messageId));

  const activePreviewPdf =
    message && previewPdfState?.messageId === message.id ? previewPdfState.attachment : null;

  // Clear preview state when switching projects or messages so navigating back
  // later never spontaneously re-opens a previously unmounted PDF modal.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional reset when route params change.
  useEffect(() => {
    setPreviewPdfState(null);
  }, [projectSlug, messageId]);

  const handlePreviewPdf = useCallback(
    (attachment: AttachmentSummary) => {
      setPdfDialogLoaded(true);
      setPreviewPdfState({ messageId, attachment });
    },
    [messageId],
  );

  // Mark message seen after configured delay when opened by a member/owner (FR-075, UI 3.7).
  useEffect(() => {
    if (!message || message.seen || effectiveRole === "viewer" || markReadDelay === "never") {
      return;
    }
    if (autoMarkedRef.current === message.id) {
      return;
    }
    if (markReadDelay === 0) {
      autoMarkedRef.current = message.id;
      toggleMessageSeen(message, true);
      return;
    }
    const timer = window.setTimeout(() => {
      autoMarkedRef.current = message.id;
      toggleMessageSeen(message, true);
    }, markReadDelay);
    return () => {
      window.clearTimeout(timer);
    };
  }, [message, effectiveRole, markReadDelay, toggleMessageSeen]);

  const currentIdx = messages.findIndex((m) => m.id === messageId);
  const previousMessage = currentIdx > 0 ? messages[currentIdx - 1] : undefined;
  const nextMessage =
    currentIdx >= 0 && currentIdx < messages.length - 1 ? messages[currentIdx + 1] : undefined;

  // Prefetch next and previous message details + warm next message render cache on fast connections (UI 4 item 7).
  useEffect(() => {
    if (nextMessage) {
      void queryClient.prefetchQuery(messageDetailQueryOptions(projectSlug, nextMessage.id));
      if (nextMessage.has_html && !isSaveDataEnabled()) {
        const renderUrl = `/render/${encodeURIComponent(projectSlug)}/${encodeURIComponent(nextMessage.id)}`;
        if (!prefetchedRenderUrls.has(renderUrl)) {
          prefetchedRenderUrls.add(renderUrl);
          if (prefetchedRenderUrls.size > 64) {
            prefetchedRenderUrls.clear();
          }
          void fetch(renderUrl, { credentials: "same-origin" }).catch(() => {
            prefetchedRenderUrls.delete(renderUrl);
          });
        }
      }
    }
    if (previousMessage) {
      void queryClient.prefetchQuery(messageDetailQueryOptions(projectSlug, previousMessage.id));
    }
  }, [queryClient, projectSlug, nextMessage, previousMessage]);

  const hasHtml = Boolean(message?.has_html);
  const hasPreview = Boolean(message?.has_html && message?.render_url);
  const hideTechnical = effectiveRole === "viewer" && project.settings.viewer_hide_technical;

  const availableTabs = useMemo<TabDefinition[]>(() => {
    const list: TabDefinition[] = [];
    if (hasPreview) {
      list.push({ id: "preview", label: t("message.tabs.preview") });
    }
    list.push({ id: "text", label: t("message.tabs.text") });
    if (!hideTechnical) {
      list.push({ id: "source", label: t("message.tabs.htmlSource") });
      list.push({ id: "headers", label: t("message.tabs.headers") });
      list.push({ id: "raw", label: t("message.tabs.raw") });
    }
    list.push({ id: "attachments", label: t("message.tabs.attachments") });
    if (!hideTechnical) {
      list.push({ id: "tech", label: t("message.tabs.tech") });
      list.push({ id: "links", label: t("message.tabs.links") });
      if (hasHtml) {
        list.push({ id: "check", label: t("message.tabs.htmlCheck") });
      }
    }
    return list;
  }, [hasHtml, hasPreview, hideTechnical, t]);

  const requestedTab = search.tab ?? savedTab;
  const activeTab: MessageTab = availableTabs.some((tab) => tab.id === requestedTab)
    ? requestedTab
    : (availableTabs[0]?.id ?? "text");

  const selectTab = useCallback(
    (tab: MessageTab) => {
      setSavedTab(tab);
      void navigate({
        to: "/p/$project/m/$messageId",
        params: { project: projectSlug, messageId },
        search: (prev) => ({ ...prev, tab }),
        replace: true,
      });
    },
    [navigate, projectSlug, messageId, setSavedTab],
  );

  // Number keys 1 to 9 switch message tabs; `t` opens the tag editor (UI 3.5 & 4 item 2).
  const tabShortcutBindings = useMemo<KeyShortcutBinding[]>(
    () => [
      ...NUMBER_KEY_TO_TAB.map(({ key, tab }) => ({
        keys: key,
        enabled: availableTabs.some((entry) => entry.id === tab),
        handler: () => selectTab(tab),
      })),
      {
        keys: "t",
        enabled: effectiveRole !== "viewer",
        handler: () => setTagEditorOpen(true),
      },
    ],
    [availableTabs, selectTab, effectiveRole, setTagEditorOpen],
  );

  useKeyShortcuts(tabShortcutBindings, { singleKeyEnabled });

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % availableTabs.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + availableTabs.length) % availableTabs.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = availableTabs.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    e.preventDefault();
    const nextTab = availableTabs[nextIndex];
    if (nextTab) {
      selectTab(nextTab.id);
      tabRefs.current[nextTab.id]?.focus();
    }
  };

  if (isPending) {
    return (
      <div className="flex h-full flex-col bg-surface p-5">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="mt-3 h-4 w-1/3" />
        <Skeleton className="mt-2 h-4 w-1/2" />
        <Skeleton className="mt-6 h-8 w-full" />
        <Skeleton className="mt-4 flex-1 w-full" />
      </div>
    );
  }

  if (error || !message) {
    const isNotFound = error instanceof ApiError && error.status === 404;
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState
          icon={isNotFound ? MailX : AlertCircle}
          title={isNotFound ? t("message.notFoundTitle") : t("message.loadErrorTitle")}
          description={isNotFound ? t("message.notFoundDescription") : getApiErrorMessage(error)}
          action={
            !isNotFound ? (
              <Button variant="outline" size="xs" onClick={() => void refetch()}>
                {t("common.retry")}
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  return (
    <article
      aria-label={t("message.viewerAria")}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <MessageHeader
        projectSlug={projectSlug}
        projectRole={effectiveRole}
        hideTechnical={hideTechnical}
        projectTags={tags}
        message={message}
        hasPrevious={Boolean(previousMessage)}
        hasNext={Boolean(nextMessage)}
        onPrevious={() => {
          if (previousMessage) {
            void navigate({
              to: "/p/$project/m/$messageId",
              params: { project: projectSlug, messageId: previousMessage.id },
              search: (prev) => prev,
            });
          }
        }}
        onNext={() => {
          if (nextMessage) {
            void navigate({
              to: "/p/$project/m/$messageId",
              params: { project: projectSlug, messageId: nextMessage.id },
              search: (prev) => prev,
            });
          }
        }}
        onToggleSeen={() => toggleMessageSeen(message)}
        onUpdateTags={(nextTags) => updateMessageTags(message, nextTags)}
        onDelete={() => deleteMessageWithUndo(message)}
        isUpdatingSeen={isUpdatingSeen}
        isUpdatingTags={isUpdatingTags}
        tagEditorOpen={tagEditorOpen}
        onTagEditorOpenChange={setTagEditorOpen}
      />

      <div
        role="tablist"
        aria-label={t("message.viewsTablistAria")}
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface px-4"
      >
        {availableTabs.map((tab, idx) => {
          const selected = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              id={`msg-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`msg-tabpanel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={cn(
                // Tabs are the primary navigation of the pane: 13 px with an accent
                // underline; the preview toolbar below them is 12 px and quieter.
                "relative inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-2.5 text-[13px] font-medium transition-colors focus-visible:-outline-offset-2",
                selected
                  ? "border-accent text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{tab.label}</span>
              {tab.id === "attachments" && message.attachments.length > 0 ? (
                <Badge variant="neutral">{message.attachments.length}</Badge>
              ) : null}
            </button>
          );
        })}
      </div>

      <div
        id={`msg-tabpanel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`msg-tab-${activeTab}`}
        className="min-h-0 flex-1 overflow-hidden"
      >
        {activeTab === "preview" ? <PreviewTab key={message.id} message={message} /> : null}
        {activeTab === "text" ? <TextTab message={message} /> : null}
        {activeTab === "source" ? (
          <HtmlSourceTab
            projectSlug={projectSlug}
            messageId={message.id}
            hasHtml={message.has_html}
          />
        ) : null}
        {activeTab === "headers" ? (
          <HeadersTab
            projectSlug={projectSlug}
            messageId={message.id}
            initialHeaders={message.headers}
          />
        ) : null}
        {activeTab === "raw" ? (
          <RawTab projectSlug={projectSlug} messageId={message.id} sizeBytes={message.size_bytes} />
        ) : null}
        {activeTab === "attachments" ? (
          <AttachmentsTab
            projectSlug={projectSlug}
            messageId={message.id}
            attachments={message.attachments}
            inlinePdfEnabled={inlinePdfEnabled}
            onPreviewPdf={handlePreviewPdf}
          />
        ) : null}
        {activeTab === "tech" ? <TechTab message={message} /> : null}
        {activeTab === "links" ? (
          <Suspense fallback={<LinksTabFallback />}>
            <LinksTab
              key={`${projectSlug}:${message.id}`}
              projectSlug={projectSlug}
              messageId={message.id}
              effectiveRole={effectiveRole}
              linkCheckEnabled={linkCheckEnabled}
              mode={instanceMode}
            />
          </Suspense>
        ) : null}
        {activeTab === "check" ? (
          <Suspense fallback={<HtmlCheckTabFallback />}>
            <HtmlCheckTab key={message.id} projectSlug={projectSlug} messageId={message.id} />
          </Suspense>
        ) : null}
      </div>

      {/* FR-072: the attachment strip accompanies the reading views (Preview, Text) only. */}
      {activeTab === "preview" || activeTab === "text" ? (
        <AttachmentStrip
          projectSlug={projectSlug}
          messageId={message.id}
          attachments={message.attachments}
          inlinePdfEnabled={inlinePdfEnabled}
          onPreviewPdf={handlePreviewPdf}
        />
      ) : null}

      {pdfDialogLoaded ? (
        <Suspense fallback={null}>
          <PdfPreviewDialog
            open={activePreviewPdf !== null}
            onOpenChange={(open) => {
              if (!open) {
                setPreviewPdfState(null);
              }
            }}
            projectSlug={projectSlug}
            messageId={message.id}
            attachment={activePreviewPdf}
          />
        </Suspense>
      ) : null}
    </article>
  );
}
