"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCurrentUser } from "@/lib/use-user";
import { useLocale, type Locale } from "@/lib/i18n";

const LABELS: Record<Locale, { decisions: string; finance: string }> = {
  ru: { decisions: "Решения", finance: "Финансы" },
  az: { decisions: "Qərarlar", finance: "Maliyyə" },
  en: { decisions: "Decisions", finance: "Finance" },
};

/**
 * Tabs of the Decision Center. "Финансы" is the former "Обзор финансов"
 * menu item, kept at its own address (/app/finance/overview).
 */
export default function DecisionTabs() {
  const pathname = usePathname();
  const user = useCurrentUser();
  const locale = useLocale();
  const perms = user?.permissions ?? [];
  const tabs = [
    { href: "/app/command-center", label: LABELS[locale].decisions, show: perms.includes("analytics.read") },
    { href: "/app/finance/overview", label: LABELS[locale].finance, show: perms.includes("finance.overview.read") },
  ].filter((tab) => tab.show);
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={LABELS[locale].decisions} className="flex gap-1 border-b border-line bg-white px-4 sm:px-6 lg:px-8" data-testid="decision-tabs">
      {tabs.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
              active ? "border-brand text-ink" : "border-transparent text-ink/60 hover:text-ink"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
