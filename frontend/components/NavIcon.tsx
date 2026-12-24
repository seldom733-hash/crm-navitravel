import {
  ArrowLeftRight,
  BookOpen,
  ChartColumn,
  Clock,
  CreditCard,
  FileText,
  FolderTree,
  Gauge,
  Gift,
  GitMerge,
  House,
  LifeBuoy,
  List,
  Megaphone,
  MessageCircle,
  Package,
  Percent,
  Plug,
  ReceiptText,
  RefreshCcw,
  Route,
  SquarePlus,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { NavIconKey } from "@/lib/nav";

/** One line-icon set for the sidebar (replaces the former emoji). */
export const NAV_ICONS: Record<NavIconKey, LucideIcon> = {
  home: House,
  chat: MessageCircle,
  support: LifeBuoy,
  request: SquarePlus,
  registry: List,
  clients: Users,
  documents: FileText,
  payments: CreditCard,
  obligations: ReceiptText,
  ledger: BookOpen,
  bonus: Gift,
  decision: Gauge,
  analytics: ChartColumn,
  assignment: Route,
  users: UserCog,
  integrations: Plug,
  references: FolderTree,
  markup: Percent,
  terms: Clock,
  fx: ArrowLeftRight,
  catalog: Package,
  matching: GitMerge,
  supplier_updates: RefreshCcw,
  marketing: Megaphone,
};

export default function NavIcon({ name, className = "size-[18px]" }: { name: NavIconKey; className?: string }) {
  const Icon = NAV_ICONS[name];
  return <Icon className={className} strokeWidth={1.8} aria-hidden="true" />;
}
