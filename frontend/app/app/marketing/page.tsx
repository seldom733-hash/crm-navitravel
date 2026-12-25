"use client";

import { WorkspaceKpiPageSkeleton } from "@/components/internal/WorkspaceSkeletons";
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import { api, type Page } from "@/lib/api";
import PageHeader from "@/components/PageHeader";
import StatusBadge from "@/components/StatusBadge";
import Kpi from "@/components/Kpi";
import Pagination from "@/components/Pagination";
import PanelFrame from "@/components/PanelFrame";
import { useLocale, t } from "@/lib/i18n";
import TableExportButton from "@/components/TableExportButton";

/* ── Types ─────────────────────────────────────────────────────────────────── */

interface Campaign {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  objective?: string | null;
  status: string;
  partnerId?: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

interface CampaignAudience {
  id: string;
  code: string;
  campaignId: string;
  name: string;
  description?: string | null;
  criteria?: Record<string, unknown> | null;
  partnerId?: string | null;
  createdById: string;
  createdAt: string;
}

interface CampaignAttribution {
  id: string;
  campaignId: string;
  entityType: string;
  entityId: string;
  attributionType: string;
  attributedAt: string;
  notes?: string | null;
  partnerId?: string | null;
  createdById: string;
}

type Tab = "campaigns" | "audiences" | "attributions";

const STATUS_LABELS: Record<string, string> = {
  DRAFT: "marketing.status.draft",
  SCHEDULED: "marketing.status.scheduled",
  ACTIVE: "marketing.status.active",
  PAUSED: "marketing.status.paused",
  COMPLETED: "marketing.status.completed",
  CANCELLED: "marketing.status.cancelled",
};

const VALID_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["PAUSED", "COMPLETED", "CANCELLED"],
  PAUSED: ["ACTIVE", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

const OBJECTIVE_OPTIONS: Record<string, string> = {
  AWARENESS: "marketing.objective.awareness",
  ENGAGEMENT: "marketing.objective.engagement",
  CONVERSION: "marketing.objective.conversion",
  RETENTION: "marketing.objective.retention",
  REACTIVATION: "marketing.objective.reactivation",
};

/** Whitelisted criteria keys for readable display */
const CRITERIA_LABELS: Record<string, string> = {
  lifecycle: "marketing.criteria.lifecycle",
  leadSource: "marketing.criteria.leadSource",
  tags: "marketing.criteria.tags",
  status: "marketing.criteria.status",
  customerType: "marketing.criteria.customerType",
};

function formatCriteria(criteria: Record<string, unknown>, locale: "ru" | "az" | "en"): { key: string; value: string }[] {
  const result: { key: string; value: string }[] = [];
  for (const [k, v] of Object.entries(criteria)) {
    if (k in CRITERIA_LABELS) {
      const label = t(CRITERIA_LABELS[k], locale);
      const val = Array.isArray(v) ? v.join(", ") : String(v);
      result.push({ key: label, value: val });
    }
  }
  return result;
}

/* ── Main Component ────────────────────────────────────────────────────────── */

function MarketingContent() {
  const locale = useLocale();
  const [tab, setTab] = useState<Tab>("campaigns");
  const [campaigns, setCampaigns] = useState<Page<Campaign> | null>(null);
  const [audiences, setAudiences] = useState<CampaignAudience[] | null>(null);
  const [attributions, setAttributions] = useState<CampaignAttribution[] | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", objective: "" as string });
  const [expandedCampaign, setExpandedCampaign] = useState<string | null>(null);

  // ── Load campaigns ──
  const loadCampaigns = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const qs = new URLSearchParams({ page: String(page), pageSize: "20" });
      const res = await api.get<Page<Campaign>>(`/marketing/campaigns?${qs}`);
      setCampaigns(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [page]);

  // ── Load audiences for a campaign ──
  const loadAudiences = useCallback(async (campaignId: string) => {
    try {
      const res = await api.get<CampaignAudience[]>(`/marketing/campaigns/${campaignId}/audiences`);
      setAudiences(res);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // ── Load attributions for a campaign ──
  const loadAttributions = useCallback(async (campaignId: string) => {
    try {
      const res = await api.get<CampaignAttribution[]>(`/marketing/campaigns/${campaignId}/attributions`);
      setAttributions(res);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (tab === "campaigns") void loadCampaigns();
  }, [tab, loadCampaigns]);

  // ── Create campaign ──
  const createCampaign = async () => {
    if (!form.name.trim()) return;
    setCreating(true);
    setError("");
    try {
      await api.post("/marketing/campaigns", {
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        objective: form.objective || undefined,
      });
      setShowCreate(false);
      setForm({ name: "", description: "", objective: "" });
      await loadCampaigns();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  // ── Transition campaign ──
  const transitionCampaign = async (id: string, status: string) => {
    try {
      await api.post(`/marketing/campaigns/${id}/transition`, { status });
      await loadCampaigns();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // ── Toggle campaign detail (load audiences + attributions) ──
  const toggleCampaignDetail = async (id: string) => {
    if (expandedCampaign === id) {
      setExpandedCampaign(null);
      setAudiences(null);
      setAttributions(null);
    } else {
      setExpandedCampaign(id);
      await Promise.all([loadAudiences(id), loadAttributions(id)]);
    }
  };

  const campaign = expandedCampaign ? campaigns?.items?.find((c) => c.id === expandedCampaign) : null;

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          title={t("marketing.title", locale)}
          breadcrumbs={["Navitravel", t("marketing.title", locale)]}
          actions={
            <div className="flex items-center gap-2">
              {tab === "campaigns" && (
                <button
                  onClick={() => setShowCreate(true)}
                  className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-brand-dark"
                >
                  ＋ {t("marketing.create_campaign", locale)}
                </button>
              )}
              {tab === "campaigns" && (
                <TableExportButton exportUrl="/api/v1/marketing/campaigns/export" />
              )}
              <button
                onClick={() => tab === "campaigns" && void loadCampaigns()}
                className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink/60 hover:bg-panel"
              >
                ⟳
              </button>
            </div>
          }
        />

        {/* Tabs */}
        <div className="flex gap-1 border-b border-line bg-panel px-6 pt-2">
          {(["campaigns", "audiences", "attributions"] as const).map((t_) => (
            <button
              key={t_}
              onClick={() => { setTab(t_); setExpandedCampaign(null); setAudiences(null); setAttributions(null); }}
              className={`rounded-t-lg px-4 py-2 text-sm font-medium transition-colors ${
                tab === t_ ? "bg-white text-brand shadow-sm" : "text-ink/60 hover:text-ink"
              }`}
            >
              {t(`marketing.tab.${t_}`, locale)}
            </button>
          ))}
        </div>

        <div className="space-y-4 p-6">
          {/* KPIs */}
          {tab === "campaigns" && (
            <Kpi items={[
              { label: t("marketing.total_campaigns", locale), value: campaigns?.total ?? 0, icon: "📣" },
            ]} />
          )}

          {/* Error */}
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
              <div className="font-medium">{t("marketing.error.load_failed", locale)}</div>
              <div className="mt-1 text-xs text-red-500">{error}</div>
              <button
                onClick={() => { setError(""); tab === "campaigns" && void loadCampaigns(); }}
                className="mt-2 rounded border border-red-300 bg-white px-3 py-1 text-xs text-red-600 hover:bg-red-50"
              >
                {t("marketing.error.retry", locale)}
              </button>
            </div>
          )}

          {/* Campaigns Tab */}
          {tab === "campaigns" && (
            <div className="overflow-hidden rounded-xl border border-line bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-panel text-xs uppercase tracking-wide text-ink/60">
                  <tr>
                    <th className="px-4 py-2.5">{t("marketing.col.code", locale)}</th>
                    <th className="px-4 py-2.5">{t("marketing.col.name", locale)}</th>
                    <th className="px-4 py-2.5">{t("marketing.col.status", locale)}</th>
                    <th className="px-4 py-2.5">{t("marketing.col.scope", locale)}</th>
                    <th className="px-4 py-2.5">{t("marketing.col.created", locale)}</th>
                    <th className="px-4 py-2.5 text-right">{t("marketing.lifecycle.to", locale)}</th>
                  </tr>
                </thead>
                <tbody>
                  {(campaigns?.items ?? []).map((c) => (
                    <Fragment key={c.id}>
                      <tr className="border-b border-line transition-colors hover:bg-brand/50">
                        <td className="px-4 py-2.5">
                          <button onClick={() => void toggleCampaignDetail(c.id)} className="font-mono text-xs text-brand hover:underline">
                            {c.code}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 font-medium text-ink">{c.name}</td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={c.status} />
                        </td>
                        <td className="px-4 py-2.5 text-ink/60">
                          {c.partnerId ? c.partnerId.substring(0, 8) + "…" : t("marketing.scope.platform", locale)}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-ink/60">
                          {new Date(c.createdAt).toLocaleDateString(locale)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="flex items-center justify-end gap-1">
                            {(VALID_TRANSITIONS[c.status] ?? []).map((next) => (
                              <button
                                key={next}
                                onClick={() => void transitionCampaign(c.id, next)}
                                className="rounded border border-line px-2 py-0.5 text-[10px] font-medium text-ink/60 transition-colors hover:bg-panel hover:text-ink"
                              >
                                → {t(STATUS_LABELS[next] ?? next, locale)}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                      {/* Expanded detail row */}
                      {expandedCampaign === c.id && (
                        <tr key={`${c.id}-detail`}>
                          <td colSpan={6} className="border-b border-line bg-panel/50 px-6 py-4">
                            <div className="space-y-4">
                              {c.description && (
                                <div className="text-sm text-ink/60">{c.description}</div>
                              )}

                              {/* Audiences */}
                              <div>
                                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink/60">
                                  {t("marketing.tab.audiences", locale)} ({audiences?.length ?? 0})
                                </h4>
                                {audiences && audiences.length > 0 ? (
                                  <div className="space-y-1">
                                    {audiences.map((a) => (
                                      <div key={a.id} className="flex items-center gap-3 rounded-lg border border-line bg-white px-3 py-2 text-xs">
                                        <span className="font-mono text-brand">{a.code}</span>
                                        <span className="font-medium text-ink">{a.name}</span>
                                        {a.criteria && (
                                          <div className="flex flex-wrap gap-1">
                                            {formatCriteria(a.criteria, locale).map(({ key, value }) => (
                                              <span key={key} className="rounded bg-panel px-1.5 py-0.5 text-[10px] text-ink/60">
                                                {key}: {value}
                                              </span>
                                            ))}
                                            {formatCriteria(a.criteria, locale).length === 0 && (
                                              <span className="rounded bg-panel px-1.5 py-0.5 text-[10px] text-ink/60">
                                                {JSON.stringify(a.criteria)}
                                              </span>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="text-xs text-ink/60">{t("marketing.audiences_empty", locale)}</div>
                                )}
                              </div>

                              {/* Attributions */}
                              <div>
                                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink/60">
                                  {t("marketing.tab.attributions", locale)} ({attributions?.length ?? 0})
                                </h4>
                                {attributions && attributions.length > 0 ? (
                                  <div className="space-y-1">
                                    {attributions.map((a) => (
                                      <div key={a.id} className="flex items-center gap-3 rounded-lg border border-line bg-white px-3 py-2 text-xs">
                                        <span className="rounded bg-brand/15 px-1.5 py-0.5 font-semibold text-brand-dark">{a.entityType}</span>
                                        <span className="font-mono text-ink/60">{a.entityId.substring(0, 8)}…</span>
                                        <span className="text-ink/60">{a.attributionType}</span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="text-xs text-ink/60">{t("marketing.attributions_empty", locale)}</div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                  {(campaigns?.items ?? []).length === 0 && !loading && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-sm text-ink/60">
                        {t("marketing.campaigns_empty", locale)}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {campaigns && campaigns.total > 0 && (
                <Pagination page={page} pageSize={20} total={campaigns.total} onPageChange={(p) => setPage(p)} />
              )}
            </div>
          )}

          {/* Audiences Tab (all campaigns) */}
          {tab === "audiences" && (
            <div className="rounded-xl border border-line bg-white p-6 shadow-sm">
              <div className="text-sm text-ink/60">
                {t("marketing.audiences_empty", locale)}
              </div>
            </div>
          )}

          {/* Attributions Tab (all campaigns) */}
          {tab === "attributions" && (
            <div className="rounded-xl border border-line bg-white p-6 shadow-sm">
              <div className="text-sm text-ink/60">
                {t("marketing.attributions_empty", locale)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Create Campaign Panel */}
      {showCreate && (
        <PanelFrame
          title={t("marketing.create_campaign", locale)}
          subtitle={t("marketing.title", locale)}
          onClose={() => setShowCreate(false)}
        >
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">
              {t("marketing.create.form.name", locale)} *
            </label>
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
              maxLength={200}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">
              {t("marketing.create.form.description", locale)}
            </label>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              rows={3}
              maxLength={2000}
              className="w-full resize-none rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">
              {t("marketing.create.form.objective", locale)}
            </label>
            <select
              value={form.objective}
              onChange={(e) => setForm({ ...form, objective: e.target.value })}
              className="w-full rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
            >
              <option value="">—</option>
              {Object.entries(OBJECTIVE_OPTIONS).map(([val, i18nKey]) => (
                <option key={val} value={val}>{t(i18nKey, locale)}</option>
              ))}
            </select>
          </div>
          <button
            onClick={() => void createCampaign()}
            disabled={creating || !form.name.trim()}
            className="w-full rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50"
          >
            {creating ? "…" : t("marketing.create.submit", locale)}
          </button>
        </PanelFrame>
      )}
    </div>
  );
}

export default function MarketingPage() {
  return (
    <Suspense fallback={<WorkspaceKpiPageSkeleton />}>
      <MarketingContent />
    </Suspense>
  );
}

