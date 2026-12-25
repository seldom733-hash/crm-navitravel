"use client";

import { useGlobalBranding } from "@/lib/use-global-branding";

export default function PageHeader({
  title,
  breadcrumbs,
  actions,
}: {
  title: string;
  breadcrumbs: string[];
  actions?: React.ReactNode;
}) {
  const { brandName } = useGlobalBranding();

  // Replace hardcoded "Navitravel" with canonical brand name from constructor.
  const resolved = breadcrumbs.map((c, i) => (i === 0 && c === "Navitravel" ? brandName : c));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-white px-6 py-4">
      <div>
        <div className="text-xs text-ink/60">
          {resolved.map((c, i) => (
            <span key={i}>
              {i > 0 && <span className="mx-1">/</span>}
              {c}
            </span>
          ))}
        </div>
        <h1 className="mt-0.5 text-lg font-bold text-ink">{title}</h1>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

