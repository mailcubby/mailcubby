import { Link } from "@tanstack/react-router";
import { Dialog } from "@/components/ui/dialog";
import { type TranslationKey, useI18n } from "@/lib/i18n";
import { useSingleKeyShortcutsPreference } from "@/lib/preferences";

interface ShortcutGroup {
  titleKey: TranslationKey;
  items: ReadonlyArray<{
    keys: ReadonlyArray<string>;
    descriptionKey: TranslationKey;
  }>;
}

const SHORTCUT_GROUPS: ReadonlyArray<ShortcutGroup> = [
  {
    titleKey: "shortcuts.navigation.title",
    items: [
      { keys: ["j", "k"], descriptionKey: "shortcuts.navigation.nextPrev" },
      { keys: ["Enter", "o"], descriptionKey: "shortcuts.navigation.openMessage" },
      { keys: ["Esc"], descriptionKey: "shortcuts.navigation.closeOrReturn" },
      { keys: ["["], descriptionKey: "shortcuts.navigation.toggleSidebar" },
      { keys: ["g", "p"], descriptionKey: "shortcuts.navigation.goProjects" },
      { keys: ["g", "s"], descriptionKey: "shortcuts.navigation.goProjectSettings" },
      { keys: ["g", "a"], descriptionKey: "shortcuts.navigation.goPreferences" },
    ],
  },
  {
    titleKey: "shortcuts.messageActions.title",
    items: [
      { keys: ["e", "#", "Del"], descriptionKey: "shortcuts.messageActions.delete" },
      { keys: ["u"], descriptionKey: "shortcuts.messageActions.toggleRead" },
      { keys: ["t"], descriptionKey: "shortcuts.messageActions.editTags" },
      { keys: ["x"], descriptionKey: "shortcuts.messageActions.select" },
      { keys: ["Shift+j", "Shift+k"], descriptionKey: "shortcuts.messageActions.extendSelection" },
    ],
  },
  {
    titleKey: "shortcuts.messageViews.title",
    items: [
      { keys: ["1–7"], descriptionKey: "shortcuts.messageViews.switchTab" },
      { keys: ["8"], descriptionKey: "shortcuts.messageViews.linksTab" },
      { keys: ["9"], descriptionKey: "shortcuts.messageViews.htmlCheckTab" },
      { keys: ["d"], descriptionKey: "shortcuts.messageViews.cycleDevice" },
      { keys: ["i"], descriptionKey: "shortcuts.messageViews.toggleImages" },
    ],
  },
  {
    titleKey: "shortcuts.global.title",
    items: [
      { keys: ["⌘/Ctrl", "K"], descriptionKey: "shortcuts.global.commandPalette" },
      { keys: ["/"], descriptionKey: "shortcuts.global.focusSearch" },
      { keys: ["n"], descriptionKey: "shortcuts.global.newProject" },
      { keys: ["?"], descriptionKey: "shortcuts.global.help" },
    ],
  },
];

export interface ShortcutsHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutsHelpDialog({ open, onOpenChange }: ShortcutsHelpDialogProps) {
  const [singleKeyEnabled] = useSingleKeyShortcutsPreference();
  const { t, tRich } = useI18n();

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("shortcuts.title")}
      description={t("shortcuts.description")}
      className="w-[min(94vw,42rem)]"
    >
      <div className="flex flex-col gap-5">
        <div className="grid gap-5 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => {
            const groupTitle = t(group.titleKey);
            return (
              <section key={group.titleKey} aria-label={groupTitle} className="flex flex-col gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {groupTitle}
                </h3>
                <dl className="flex flex-col gap-1.5 text-xs">
                  {group.items.map((item) => (
                    <div
                      key={item.descriptionKey}
                      className="flex items-center justify-between gap-3 py-0.5"
                    >
                      <dt className="text-foreground">{t(item.descriptionKey)}</dt>
                      <dd className="flex shrink-0 items-center gap-1">
                        {item.keys.map((keyLabel) => (
                          <kbd
                            key={keyLabel}
                            className="inline-flex min-w-5 items-center justify-center rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground"
                          >
                            {keyLabel}
                          </kbd>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
          <span>
            {tRich("shortcuts.status", {
              status: (
                <strong className="font-medium text-foreground">
                  {singleKeyEnabled ? t("shortcuts.enabled") : t("shortcuts.disabled")}
                </strong>
              ),
            })}
          </span>
          <Link
            to="/account/preferences"
            onClick={() => onOpenChange(false)}
            className="font-medium text-accent hover:underline"
          >
            {t("shortcuts.manageInPreferences")}
          </Link>
        </div>
      </div>
    </Dialog>
  );
}
