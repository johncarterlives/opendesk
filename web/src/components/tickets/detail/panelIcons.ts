// The icons an http ticket panel can wear (TicketPanel.icon "lucide:<name>"), by their stable
// lucide name, with the words people search them by. The API takes exactly these names: its
// copy is internal/integrations/panels/icon.go, and a Go test reads this file to keep the two
// the same. Only these components ever render; a name not here shows the globe.

import {
  BookOpen,
  Bug,
  Building2,
  Calendar,
  ChartLine,
  CreditCard,
  Database,
  FileText,
  GitPullRequest,
  Globe,
  LifeBuoy,
  Package,
  Receipt,
  Server,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SquareKanban,
  Store,
  Terminal,
  Ticket,
  Truck,
  Wallet,
  Wrench,
  type LucideIcon,
} from "lucide-react";

export type PanelIconDef = { name: string; icon: LucideIcon; words: string };

/** The prefix of an icon of the list in TicketPanel.icon. */
export const PANEL_ICON_PREFIX = "lucide:";

export const PANEL_ICONS: PanelIconDef[] = [
  { name: "globe", icon: Globe, words: "globe website web url default" },
  { name: "bug", icon: Bug, words: "bug issue tracker defect jira linear github" },
  { name: "ticket", icon: Ticket, words: "ticket issue tracker support" },
  { name: "square-kanban", icon: SquareKanban, words: "kanban board project tasks" },
  { name: "git-pull-request", icon: GitPullRequest, words: "git pull request code github gitlab" },
  { name: "credit-card", icon: CreditCard, words: "card payment billing stripe" },
  { name: "receipt", icon: Receipt, words: "receipt invoice billing" },
  { name: "wallet", icon: Wallet, words: "wallet balance billing subscription" },
  { name: "shield-check", icon: ShieldCheck, words: "shield admin security account" },
  { name: "wrench", icon: Wrench, words: "wrench admin tool maintenance" },
  { name: "settings", icon: Settings, words: "settings gear admin configuration" },
  { name: "terminal", icon: Terminal, words: "terminal console developer logs" },
  { name: "book-open", icon: BookOpen, words: "book docs documentation guide" },
  { name: "file-text", icon: FileText, words: "file document contract docs" },
  { name: "database", icon: Database, words: "database data records sql" },
  { name: "server", icon: Server, words: "server hosting infrastructure" },
  { name: "shopping-cart", icon: ShoppingCart, words: "cart shop orders checkout" },
  { name: "store", icon: Store, words: "store shop retail" },
  { name: "package", icon: Package, words: "package parcel order erp" },
  { name: "truck", icon: Truck, words: "truck delivery shipping carrier" },
  { name: "building-2", icon: Building2, words: "building company crm account" },
  { name: "chart-line", icon: ChartLine, words: "chart analytics usage metrics" },
  { name: "life-buoy", icon: LifeBuoy, words: "life buoy help support" },
  { name: "calendar", icon: Calendar, words: "calendar booking schedule appointment" },
];

const byName = new Map(PANEL_ICONS.map((d) => [d.name, d]));

/** What a panel's icon draws: an emoji, an icon of the list, or nothing (the globe). */
export function panelIcon(icon: string | undefined): { emoji: string } | { def: PanelIconDef } | null {
  if (!icon) return null;
  if (icon.startsWith(PANEL_ICON_PREFIX)) {
    const def = byName.get(icon.slice(PANEL_ICON_PREFIX.length));
    return def ? { def } : null;
  }
  return { emoji: icon };
}

/** Icons whose name or words start with each word of the query. */
export function searchPanelIcons(q: string): PanelIconDef[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return PANEL_ICONS;
  return PANEL_ICONS.filter((d) => {
    const words = `${d.name.replace(/-/g, " ")} ${d.words}`.split(" ");
    return terms.every((t) => words.some((w) => w.startsWith(t)));
  });
}
