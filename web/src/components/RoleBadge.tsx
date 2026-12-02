import { Crown, Eye, type LucideIcon, Pencil } from "lucide-react";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import type { ProjectRole } from "@/lib/api";
import { type TranslationKey, useI18n } from "@/lib/i18n";

const ROLE_STYLE: Record<
  ProjectRole,
  { variant: BadgeVariant; Icon: LucideIcon; labelKey: TranslationKey }
> = {
  owner: { variant: "accent", Icon: Crown, labelKey: "roles.owner" },
  member: { variant: "info", Icon: Pencil, labelKey: "roles.member" },
  viewer: { variant: "neutral", Icon: Eye, labelKey: "roles.viewer" },
};

export interface RoleBadgeProps {
  role: ProjectRole;
  className?: string;
}

/** RoleBadge shows a project role as text with a lucide icon (owner crown, member pencil, viewer eye). */
export function RoleBadge({ role, className }: RoleBadgeProps) {
  const { t } = useI18n();
  const { variant, Icon, labelKey } = ROLE_STYLE[role];
  return (
    <Badge variant={variant} className={className}>
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      {t(labelKey)}
    </Badge>
  );
}
