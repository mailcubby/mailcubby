import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowUp,
  Check,
  CheckSquare,
  Inbox,
  Mail,
  MailCheck,
  MailOpen,
  PanelLeftOpen,
  Paperclip,
  RefreshCw,
  SearchX,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/EmptyState";
import { useRealtime } from "@/components/RealtimeProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchBar } from "@/features/inbox/SearchBar";
import {
  combineQueryAndTag,
  type DeleteAllFilterParams,
  deleteAllFilterParams,
} from "@/features/inbox/searchQuery";
import { TagPickerPopover } from "@/features/inbox/TagPickerPopover";
import {
  api,
  type MessageSummary,
  type ProjectDetail,
  type ProjectRole,
  type SMTPCredential,
  type TagSummary,
  unwrap,
} from "@/lib/api";
import {
  formatCount,
  formatExactTimestamp,
  formatRelativeTime,
  getSenderLabel,
  PROJECT_COLOR_DOT_CLASS,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import {
  useClock24hPreference,
  useDensityPreference,
  useSingleKeyShortcutsPreference,
} from "@/lib/preferences";
import { messageDetailQueryOptions } from "@/lib/queries";
import { type KeyShortcutBinding, useKeyShortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import type { InboxFilter } from "@/routes/p.$project";

const SKELETON_ROWS = ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8"] as const;
const HOVER_PREFETCH_DELAY_MS = 100;

export interface MessageListPaneProps {
  project: ProjectDetail;
  effectiveRole: ProjectRole;
  tags: ReadonlyArray<TagSummary>;
  credentials: ReadonlyArray<SMTPCredential>;
  messages: ReadonlyArray<MessageSummary>;
  recentSenders: ReadonlyArray<string>;
  filter: InboxFilter;
  searchQuery: string;
  activeTag?: string;
  activeCredentialLabel?: string;
  activeCredentialId?: number;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onChangeQuery: (next: string) => void;
  onClearTag: () => void;
  onClearCredential: () => void;
  onClearSearchAll: () => void;
  activeMessageId: string | undefined;
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  onFetchNextPage: () => void;
  onRefresh: () => void;
  onMutated: () => Promise<void>;
  onDeleteSingle: (message: MessageSummary) => void;
  onToggleSeen: (message: MessageSummary) => void;
  readingPaneRef: RefObject<HTMLDivElement | null>;
  deleteAllOpen: boolean;
  onDeleteAllOpenChange: (open: boolean) => void;
  showSidebarTrigger?: boolean;
  onOpenSidebar?: () => void;
  /** False below 768 px, where the list is the only pane and owns the empty state. */
  readingPaneVisible: boolean;
  onSendTestEmail?: () => void;
  sendingTestEmail?: boolean;
}

export function MessageListPane({
  project,
  effectiveRole,
  tags,
  credentials,
  messages,
  recentSenders,
  filter,
  searchQuery,
  activeTag,
  activeCredentialLabel,
  activeCredentialId,
  searchInputRef,
  onChangeQuery,
  onClearTag,
  onClearCredential,
  onClearSearchAll,
  activeMessageId,
  isLoading,
  isFetchingNextPage,
  hasNextPage,
  onFetchNextPage,
  onRefresh,
  onMutated,
  onDeleteSingle,
  onToggleSeen,
  readingPaneRef,
  deleteAllOpen,
  onDeleteAllOpenChange,
  showSidebarTrigger = false,
  onOpenSidebar,
  readingPaneVisible,
  onSendTestEmail,
  sendingTestEmail = false,
}: MessageListPaneProps) {
  const { t, tp } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const { highlightedMessageIds, subscribeArrivals } = useRealtime();
  const [density] = useDensityPreference();
  const [singleKeyEnabled] = useSingleKeyShortcutsPreference();
  const [clock24h] = useClock24hPreference();

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [newSinceScrolled, setNewSinceScrolled] = useState(0);
  const [now, setNow] = useState(() => new Date());

  const tagColorByLower = useMemo(() => {
    const map = new Map<string, string>();
    for (const tag of tags) {
      map.set(
        tag.name.toLowerCase(),
        PROJECT_COLOR_DOT_CLASS[tag.color] ?? PROJECT_COLOR_DOT_CLASS.slate,
      );
    }
    return map;
  }, [tags]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  // Track new arrivals when the list is scrolled down ("N new" pill, UI 4 item 3).
  useEffect(() => {
    setNewSinceScrolled(0);
    return subscribeArrivals((arrivedProject) => {
      if (arrivedProject !== project.slug) {
        return;
      }
      const el = scrollRef.current;
      if (el && el.scrollTop > 40) {
        setNewSinceScrolled((prev) => prev + 1);
      }
    });
  }, [project.slug, subscribeArrivals]);

  const isViewer = effectiveRole === "viewer";

  // Clear selection whenever entering viewer mode / viewer preview.
  useEffect(() => {
    if (isViewer) {
      setSelectedIds(new Set());
      setLastSelectedIndex(null);
      setConfirmBulkDelete(false);
      setBulkTagOpen(false);
    }
  }, [isViewer]);

  // Prune selection when project changes or deleted messages disappear.
  useEffect(() => {
    const existing = new Set(messages.map((m) => m.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) {
        return prev;
      }
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (existing.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [messages]);

  const activeFilterQuery = combineQueryAndTag(searchQuery, activeTag, activeCredentialLabel);
  const hasActiveFilter = activeFilterQuery.length > 0;

  const bulkMutation = useMutation({
    mutationFn: async ({
      ids,
      action,
      tags: bulkTags,
    }: {
      ids: string[];
      action: "delete" | "seen" | "unseen" | "add_tags" | "remove_tags";
      tags?: string[];
    }) => {
      return unwrap(
        await api.POST("/api/v1/projects/{project}/messages/bulk", {
          params: { path: { project: project.slug } },
          body: bulkTags ? { ids, action, tags: bulkTags } : { ids, action },
        }),
      );
    },
    onSuccess: async (res, vars) => {
      setConfirmBulkDelete(false);
      setBulkTagOpen(false);
      setSelectedIds(new Set());
      setLastSelectedIndex(null);

      if (vars.action === "delete") {
        toast.success(tp("inbox.list.deletedMessages", res.affected));
        if (activeMessageId && vars.ids.includes(activeMessageId)) {
          void navigate({
            to: "/p/$project",
            params: { project: project.slug },
            search: (prev) => prev,
          });
        }
      } else if (vars.action === "seen") {
        toast.success(t("inbox.list.markedAsRead"));
      } else if (vars.action === "unseen") {
        toast.success(t("inbox.list.markedAsUnread"));
      } else if (vars.action === "add_tags") {
        toast.success(tp("inbox.list.addedTagToMessages", res.affected));
      } else {
        toast.success(tp("inbox.list.removedTagFromMessages", res.affected));
      }
      await onMutated();
    },
  });

  const deleteAllMutation = useMutation({
    mutationFn: async (filterParams: DeleteAllFilterParams) =>
      unwrap(
        await api.DELETE("/api/v1/projects/{project}/messages", {
          params: {
            path: { project: project.slug },
            ...(Object.keys(filterParams).length > 0 ? { query: filterParams } : {}),
          },
        }),
      ),
    onSuccess: async (res) => {
      onDeleteAllOpenChange(false);
      setSelectedIds(new Set());
      setLastSelectedIndex(null);
      toast.success(tp("inbox.list.deletedMessages", res.affected));
      if (activeMessageId) {
        void navigate({
          to: "/p/$project",
          params: { project: project.slug },
          search: (prev) => prev,
        });
      }
      await onMutated();
    },
  });

  // Key virtualizer rows by message ID, not index. Rows are measured dynamically
  // (measureElement), and the virtualizer caches sizes and observed elements by key.
  // With index keys, a message inserted at the top (SSE) or removed (delete, undo,
  // filter change) shifts every row to an index whose cached size belonged to another
  // message, and the reused row nodes are never re-measured, so rows overlap or leave gaps.
  const getItemKey = useCallback((index: number) => messages[index]?.id ?? index, [messages]);
  const rowEstimate = density === "compact" ? 68 : 80;
  const rowVirtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => rowEstimate,
    overscan: 8,
  });

  const prevDensityRef = useRef(density);
  useEffect(() => {
    if (prevDensityRef.current !== density) {
      prevDensityRef.current = density;
      rowVirtualizer.measure();
    }
  }, [density, rowVirtualizer]);

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    const lastItem = virtualItems[virtualItems.length - 1];
    if (!lastItem) {
      return;
    }
    if (lastItem.index >= messages.length - 5 && hasNextPage && !isFetchingNextPage) {
      onFetchNextPage();
    }
  }, [virtualItems, messages.length, hasNextPage, isFetchingNextPage, onFetchNextPage]);

  const openMessageByIndex = useCallback(
    (index: number) => {
      const target = messages[index];
      if (!target) {
        return;
      }
      rowVirtualizer.scrollToIndex(index, { align: "auto" });
      void navigate({
        to: "/p/$project/m/$messageId",
        params: { project: project.slug, messageId: target.id },
        search: (prev) => prev,
      });
    },
    [messages, navigate, project.slug, rowVirtualizer],
  );

  const handleToggleSelect = useCallback(
    (id: string, index: number, shiftKey: boolean) => {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastSelectedIndex !== null) {
          const start = Math.min(lastSelectedIndex, index);
          const end = Math.max(lastSelectedIndex, index);
          for (let i = start; i <= end; i += 1) {
            const msg = messages[i];
            if (msg) {
              next.add(msg.id);
            }
          }
        } else if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      setLastSelectedIndex(index);
    },
    [lastSelectedIndex, messages],
  );

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const bulkMutate = bulkMutation.mutate;

  const inboxShortcuts = useMemo<KeyShortcutBinding[]>(() => {
    const currentIdx = activeMessageId ? messages.findIndex((m) => m.id === activeMessageId) : -1;
    const activeMsg = currentIdx >= 0 ? messages[currentIdx] : undefined;

    const moveSelection = (delta: number, extend: boolean) => {
      if (messages.length === 0) {
        return;
      }
      let nextIdx: number;
      if (currentIdx === -1) {
        nextIdx = delta > 0 ? 0 : messages.length - 1;
      } else {
        nextIdx = Math.max(0, Math.min(messages.length - 1, currentIdx + delta));
      }
      const nextMsg = messages[nextIdx];
      if (!nextMsg) {
        return;
      }
      if (extend) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (activeMsg) {
            next.add(activeMsg.id);
          }
          next.add(nextMsg.id);
          return next;
        });
        setLastSelectedIndex(nextIdx);
      }
      openMessageByIndex(nextIdx);
    };

    const deleteCurrentOrBulk = () => {
      if (selectedArray.length > 0) {
        setConfirmBulkDelete(true);
        return;
      }
      if (activeMsg) {
        onDeleteSingle(activeMsg);
      }
    };

    return [
      {
        keys: "j",
        handler: () => moveSelection(1, false),
      },
      {
        keys: "k",
        handler: () => moveSelection(-1, false),
      },
      {
        keys: "Shift+j",
        enabled: !isViewer,
        handler: () => moveSelection(1, true),
      },
      {
        keys: "Shift+k",
        enabled: !isViewer,
        handler: () => moveSelection(-1, true),
      },
      {
        keys: "o",
        handler: () => {
          if (activeMsg) {
            readingPaneRef.current?.focus();
          } else if (messages.length > 0) {
            openMessageByIndex(0);
          }
        },
      },
      {
        keys: "Enter",
        when: (event) => {
          const target = event.target;
          return target === scrollRef.current || target === document.body;
        },
        handler: () => {
          if (activeMsg) {
            readingPaneRef.current?.focus();
          } else if (messages.length > 0) {
            openMessageByIndex(0);
          }
        },
      },
      {
        keys: "Escape",
        handler: () => {
          if (selectedIds.size > 0) {
            setSelectedIds(new Set());
            setLastSelectedIndex(null);
            return;
          }
          scrollRef.current?.focus();
        },
      },
      {
        keys: "x",
        enabled: !isViewer,
        handler: () => {
          const idx = Math.max(currentIdx, 0);
          const target = messages[idx];
          if (target) {
            handleToggleSelect(target.id, idx, false);
          }
        },
      },
      {
        keys: "e",
        enabled: !isViewer,
        handler: deleteCurrentOrBulk,
      },
      {
        keys: "#",
        enabled: !isViewer,
        handler: deleteCurrentOrBulk,
      },
      {
        keys: "Delete",
        enabled: !isViewer,
        handler: deleteCurrentOrBulk,
      },
      {
        keys: "u",
        enabled: !isViewer,
        handler: () => {
          if (selectedArray.length > 0) {
            const anyUnread = messages.some((m) => selectedIds.has(m.id) && !m.seen);
            bulkMutate({ ids: selectedArray, action: anyUnread ? "seen" : "unseen" });
            return;
          }
          if (activeMsg) {
            onToggleSeen(activeMsg);
          }
        },
      },
      {
        keys: "t",
        enabled: selectedArray.length > 0 && !isViewer,
        handler: () => setBulkTagOpen(true),
      },
    ];
  }, [
    activeMessageId,
    messages,
    openMessageByIndex,
    selectedArray,
    selectedIds,
    onDeleteSingle,
    onToggleSeen,
    readingPaneRef,
    handleToggleSelect,
    bulkMutate,
    isViewer,
  ]);

  useKeyShortcuts(inboxShortcuts, { singleKeyEnabled });

  const scheduleHoverPrefetch = useCallback(
    (messageId: string) => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        void queryClient.prefetchQuery(messageDetailQueryOptions(project.slug, messageId));
      }, HOVER_PREFETCH_DELAY_MS);
    },
    [queryClient, project.slug],
  );

  const cancelHoverPrefetch = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const allLoadedSelected = messages.length > 0 && selectedIds.size === messages.length;
  const headingLabel = activeTag
    ? `#${activeTag}`
    : activeCredentialLabel
      ? activeCredentialLabel
      : filter === "unread"
        ? t("inbox.filter.unread")
        : t("inbox.filter.inbox");
  const countDisplay = hasActiveFilter
    ? `${formatCount(messages.length)}${hasNextPage ? "+" : ""}`
    : formatCount(filter === "unread" ? project.unread_count : project.message_count);

  return (
    <section
      id="message-list"
      tabIndex={-1}
      aria-label={t("inbox.list.ariaLabel")}
      className="relative flex h-full min-w-0 flex-col bg-surface text-[13px] outline-none"
    >
      <div
        aria-hidden="true"
        data-testid="project-colour-line"
        className={cn(
          "h-0.5 shrink-0",
          PROJECT_COLOR_DOT_CLASS[project.color] ?? PROJECT_COLOR_DOT_CLASS.slate,
        )}
      />
      {!isViewer && selectedIds.size > 0 ? (
        <div
          role="toolbar"
          aria-label={t("inbox.list.bulkActionsAria")}
          className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-accent-subtle px-3"
        >
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("inbox.list.clearSelection")}
              onClick={() => {
                setSelectedIds(new Set());
                setLastSelectedIndex(null);
              }}
              className="size-7"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
            <span className="text-xs font-medium text-foreground tabular-nums">
              {tp("inbox.list.selectedCount", selectedIds.size)}
            </span>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                if (allLoadedSelected) {
                  setSelectedIds(new Set());
                } else {
                  setSelectedIds(new Set(messages.map((m) => m.id)));
                }
              }}
            >
              {allLoadedSelected ? t("inbox.list.selectNone") : t("inbox.list.selectAll")}
            </Button>
          </div>

          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="xs"
              disabled={bulkMutation.isPending}
              onClick={() => bulkMutation.mutate({ ids: selectedArray, action: "seen" })}
              title={t("inbox.list.markSelectedReadTitle")}
            >
              <MailOpen className="size-3.5" aria-hidden="true" />
              <span className="hidden xl:inline">{t("inbox.list.markRead")}</span>
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={bulkMutation.isPending}
              onClick={() => bulkMutation.mutate({ ids: selectedArray, action: "unseen" })}
              title={t("inbox.list.markSelectedUnreadTitle")}
            >
              <Mail className="size-3.5" aria-hidden="true" />
              <span className="hidden xl:inline">{t("inbox.list.markUnread")}</span>
            </Button>
            {!isViewer ? (
              <TagPickerPopover
                mode="bulk"
                open={bulkTagOpen}
                onOpenChange={setBulkTagOpen}
                projectTags={tags}
                disabled={bulkMutation.isPending}
                align="right"
                triggerLabel={t("inbox.list.tagAction")}
                triggerTitle={t("inbox.list.tagActionTitle")}
                onBulkApply={(action, tagName) => {
                  bulkMutation.mutate({
                    ids: selectedArray,
                    action,
                    tags: [tagName],
                  });
                }}
              />
            ) : null}
            <Button
              variant="destructive"
              size="xs"
              disabled={bulkMutation.isPending}
              onClick={() => setConfirmBulkDelete(true)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              <span>{t("inbox.list.deleteAction")}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <div className="flex min-w-0 items-center gap-2">
            {showSidebarTrigger && onOpenSidebar ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("inbox.list.openSidebarAria")}
                title={t("inbox.list.openSidebarTitle")}
                onClick={onOpenSidebar}
                className="size-7"
              >
                <PanelLeftOpen className="size-4" aria-hidden="true" />
              </Button>
            ) : null}
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground">
              {headingLabel}
            </h1>
            <span className="text-xs text-muted-foreground tabular-nums">{countDisplay}</span>
          </div>

          <div className="flex items-center gap-1">
            {!isViewer && messages.length > 0 ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("inbox.list.selectAllMessagesAria")}
                title={t("inbox.list.selectAllMessagesTitle")}
                onClick={() => setSelectedIds(new Set(messages.map((m) => m.id)))}
                className="size-7"
              >
                <CheckSquare className="size-3.5" aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("inbox.list.refreshMessages")}
              title={t("inbox.list.refreshMessages")}
              onClick={onRefresh}
              className="size-7"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
            </Button>
            {!isViewer && (hasActiveFilter ? messages.length > 0 : project.message_count > 0) ? (
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => onDeleteAllOpenChange(true)}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>
                  {hasActiveFilter ? t("inbox.list.deleteMatching") : t("inbox.list.deleteAll")}
                </span>
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <SearchBar
        inputRef={searchInputRef}
        value={searchQuery}
        {...(activeTag ? { activeTag } : {})}
        {...(activeCredentialLabel ? { activeCredentialLabel } : {})}
        tags={tags}
        credentials={credentials}
        recentSenders={recentSenders}
        onChangeQuery={onChangeQuery}
        onClearTag={onClearTag}
        onClearCredential={onClearCredential}
        onClearAll={onClearSearchAll}
      />

      {newSinceScrolled > 0 ? (
        <div className="pointer-events-none absolute top-13 right-0 left-0 z-20 flex justify-center">
          <button
            type="button"
            onClick={() => {
              scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
              setNewSinceScrolled(0);
            }}
            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground shadow-md transition-opacity hover:opacity-95"
          >
            <ArrowUp className="size-3" aria-hidden="true" />
            <span className="tabular-nums">
              {tp("inbox.list.newArrivals", newSinceScrolled, {
                count: formatCount(newSinceScrolled),
              })}
            </span>
          </button>
        </div>
      ) : null}

      <div
        ref={scrollRef}
        onScroll={(e) => {
          if (e.currentTarget.scrollTop <= 16 && newSinceScrolled > 0) {
            setNewSinceScrolled(0);
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {isLoading ? (
          <div className="flex flex-col divide-y divide-border">
            {SKELETON_ROWS.map((id) => (
              <div key={id} className="flex flex-col gap-2 px-3 py-3">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-3 w-10" />
                </div>
                <Skeleton className="h-3 w-48" />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            {filter === "unread" ? (
              <EmptyState
                icon={MailCheck}
                size="sm"
                title={t("inbox.list.noUnreadTitle")}
                description={t("inbox.list.noUnreadDescription")}
              />
            ) : hasActiveFilter ? (
              <EmptyState
                icon={SearchX}
                size="sm"
                title={t("inbox.list.noMatchingTitle")}
                description={t("inbox.list.noMatchingDescription")}
                action={
                  <Button variant="outline" size="xs" onClick={onClearSearchAll}>
                    {t("inbox.list.clearFilters")}
                  </Button>
                }
              />
            ) : readingPaneVisible ? (
              // Audit M6: the reading pane carries "No messages yet" and the
              // setup guide, so the list only says it is listening.
              <EmptyState
                icon={Inbox}
                size="sm"
                title={t("inbox.list.waitingTitle")}
                description={t("inbox.list.waitingDescription")}
              />
            ) : (
              // Below 768 px there is no reading pane, so the list is the empty state.
              <EmptyState
                icon={Inbox}
                size="sm"
                title={t("inbox.empty.noMessagesTitle")}
                description={
                  isViewer
                    ? t("inbox.empty.noMessagesViewerDescription", { project: project.name })
                    : t("inbox.empty.noMessagesDescription")
                }
                action={
                  !isViewer && onSendTestEmail ? (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={sendingTestEmail}
                      onClick={onSendTestEmail}
                    >
                      <Send className="size-3.5" aria-hidden="true" />
                      <span>
                        {sendingTestEmail
                          ? t("inbox.empty.sendingTestEmail")
                          : t("inbox.empty.sendTestEmail")}
                      </span>
                    </Button>
                  ) : undefined
                }
              />
            )}
          </div>
        ) : (
          <div
            role="listbox"
            tabIndex={0}
            aria-multiselectable="true"
            aria-activedescendant={activeMessageId ? `msg-row-${activeMessageId}` : undefined}
            aria-label={t("inbox.list.projectMessagesAria", { project: project.name })}
            className="relative w-full focus-visible:-outline-offset-2"
            style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
          >
            {virtualItems.map((virtualRow) => {
              const msg = messages[virtualRow.index];
              if (!msg) {
                return null;
              }
              const isSelected = selectedIds.has(msg.id);
              const isActive = activeMessageId === msg.id;
              const isArrived = highlightedMessageIds.has(msg.id);
              const sender = getSenderLabel(msg.from);
              const subject = msg.subject.trim() || t("common.noSubject");
              const relTime = formatRelativeTime(msg.received_at, now, clock24h);
              const exactTime = formatExactTimestamp(msg.received_at, clock24h).combined;
              const visibleTags = msg.tags.slice(0, 2);
              const extraTags = Math.max(0, msg.tags.length - 2);

              const handleCheckboxClick = (e: MouseEvent<HTMLSpanElement>) => {
                e.stopPropagation();
                handleToggleSelect(msg.id, virtualRow.index, e.shiftKey);
              };

              const handleOpenMessage = () => {
                void navigate({
                  to: "/p/$project/m/$messageId",
                  params: { project: project.slug, messageId: msg.id },
                  search: (prev) => prev,
                });
              };

              return (
                <div
                  key={msg.id}
                  id={`msg-row-${msg.id}`}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  role="option"
                  tabIndex={0}
                  aria-selected={isActive || isSelected}
                  onClick={handleOpenMessage}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleOpenMessage();
                    }
                  }}
                  onMouseEnter={() => scheduleHoverPrefetch(msg.id)}
                  onMouseLeave={cancelHoverPrefetch}
                  style={{
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className={cn(
                    // The list scrolls, so the focus ring sits inside the row.
                    "absolute top-0 left-0 flex w-full cursor-pointer items-start gap-2.5 border-b border-border px-3 transition-colors duration-150 focus-visible:z-10 focus-visible:-outline-offset-2",
                    density === "compact" ? "py-2" : "py-3",
                    // Open message: accent tint; checked rows: muted.
                    isActive ? "bg-accent-subtle" : isSelected ? "bg-muted" : "hover:bg-muted",
                    isArrived && "arrival-highlight",
                  )}
                >
                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    {!isViewer ? (
                      <span
                        data-testid="message-select-checkbox"
                        aria-hidden="true"
                        onClick={handleCheckboxClick}
                        className={cn(
                          "flex size-3.5 cursor-pointer items-center justify-center rounded-xs border transition-colors",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-input bg-surface hover:border-foreground",
                        )}
                      >
                        {isSelected ? <Check className="size-2.5" aria-hidden="true" /> : null}
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        msg.seen ? "bg-transparent" : "bg-accent",
                      )}
                      aria-hidden="true"
                    />
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
                    <span className="sr-only">
                      {msg.seen ? t("inbox.list.srReadFrom") : t("inbox.list.srUnreadFrom")}{" "}
                    </span>
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={cn(
                          "truncate text-[13px]",
                          msg.seen
                            ? "font-normal text-foreground"
                            : "font-semibold text-foreground",
                        )}
                      >
                        {sender}
                      </span>
                      <span
                        title={exactTime}
                        className={cn(
                          "shrink-0 text-[11px] tabular-nums",
                          msg.seen ? "text-muted-foreground" : "font-medium text-foreground",
                        )}
                      >
                        {relTime}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          "truncate text-xs text-foreground",
                          !msg.seen && "font-medium",
                        )}
                      >
                        {subject}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {msg.attachment_count > 0 ? (
                          <>
                            <Paperclip
                              className="size-3 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="sr-only">
                              {tp("inbox.list.attachmentCount", msg.attachment_count)}
                            </span>
                          </>
                        ) : null}
                        {visibleTags.map((tag) => {
                          const dot =
                            tagColorByLower.get(tag.toLowerCase()) ?? PROJECT_COLOR_DOT_CLASS.slate;
                          return (
                            <Badge
                              key={tag}
                              variant="neutral"
                              className="max-w-24 min-h-[18px] gap-1 truncate px-1.5"
                            >
                              <span
                                className={cn("size-1.5 shrink-0 rounded-full", dot)}
                                aria-hidden="true"
                              />
                              <span className="truncate">{tag}</span>
                            </Badge>
                          );
                        })}
                        {extraTags > 0 ? (
                          <Badge variant="neutral" className="min-h-[18px] px-1.5">
                            +{extraTags}
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    {msg.snippet ? (
                      <p className="truncate text-xs text-muted-foreground">{msg.snippet}</p>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {hasNextPage ? (
          <div className="flex justify-center py-3">
            <Button
              variant="ghost"
              size="xs"
              disabled={isFetchingNextPage}
              onClick={onFetchNextPage}
            >
              {isFetchingNextPage ? t("inbox.list.loadingMore") : t("inbox.list.loadMore")}
            </Button>
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmBulkDelete}
        onOpenChange={setConfirmBulkDelete}
        title={tp("inbox.list.confirmBulkDeleteTitle", selectedIds.size)}
        description={tp("inbox.list.confirmBulkDeleteDescription", selectedIds.size, {
          project: project.name,
        })}
        confirmLabel={t("inbox.list.deleteAction")}
        destructive
        pending={bulkMutation.isPending}
        onConfirm={() => bulkMutation.mutate({ ids: selectedArray, action: "delete" })}
      />

      <ConfirmDialog
        open={deleteAllOpen}
        onOpenChange={onDeleteAllOpenChange}
        title={
          hasActiveFilter
            ? tp("inbox.list.confirmDeleteMatchingTitle", messages.length, {
                count: countDisplay,
              })
            : tp("inbox.list.confirmDeleteAllTitle", project.message_count, {
                count: formatCount(project.message_count),
              })
        }
        description={
          hasActiveFilter
            ? t("inbox.list.confirmDeleteMatchingDescription", {
                project: project.name,
                query: activeFilterQuery,
              })
            : tp("inbox.list.confirmDeleteAllDescription", project.message_count, {
                count: formatCount(project.message_count),
                project: project.name,
              })
        }
        confirmLabel={hasActiveFilter ? t("inbox.list.deleteMatching") : t("inbox.list.deleteAll")}
        destructive
        pending={deleteAllMutation.isPending}
        onConfirm={() =>
          deleteAllMutation.mutate(
            deleteAllFilterParams(searchQuery, activeTag, activeCredentialId),
          )
        }
      />
    </section>
  );
}
