"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { t, type Locale } from "@/lib/i18n";

const OPTIONS = [
  { value: "FREE", key: "profile.status.available", on: "bg-emerald-600 text-white" },
  { value: "BUSY", key: "profile.status.busy", on: "bg-amber-500 text-slate-900" },
  { value: "ABSENT", key: "profile.status.away", on: "bg-slate-400 text-slate-900" },
] as const;

/**
 * Availability switch in the sidebar profile (the former "Мой статус" page).
 * It drives automatic request assignment, exactly like /app/my-status.
 */
export default function ProfileStatus({ locale }: { locale: Locale }) {
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void api.get<{ availability: string }>("/sales/assignment/me/status")
      .then((res) => { if (alive) setStatus(res.availability); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  async function choose(next: string) {
    if (next === status || busy) return;
    setBusy(true);
    try {
      await api.post("/sales/assignment/me/status", { status: next });
      setStatus(next);
    } catch {
      /* keep the previous status */
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="radiogroup" aria-label={t("profile.status", locale)} className="mb-3 flex gap-1" data-testid="profile-status">
      {OPTIONS.map((o) => {
        const active = status === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={busy}
            onClick={() => void choose(o.value)}
            className={`min-w-0 flex-1 rounded-md px-0.5 py-1.5 text-[10.5px] font-semibold leading-tight tracking-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              active ? o.on : "bg-white/10 text-white/70 hover:bg-white/20 hover:text-white"
            }`}
          >
            {t(o.key, locale)}
          </button>
        );
      })}
    </div>
  );
}
