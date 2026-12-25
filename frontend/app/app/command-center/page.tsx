"use client";

import { useEffect } from "react";
import { useCurrentUser } from "@/lib/use-user";
import { useRouter } from "next/navigation";
import { DashboardPageSkeleton } from "@/components/internal/WorkspaceSkeletons";
import { Suspense } from "react";
import { DecisionCenter } from "@/components/command-center/DecisionCenter";
import DecisionTabs from "@/components/command-center/DecisionTabs";

/**
 * Step 3.2 Stage B — Platform Command Center UI.
 *
 * Route: /app/command-center
 * Permission: analytics.read (page gate enforced by Shell + backend)
 * Sections: Executive, Operational, Financial, Marketplace
 * Timezone: fixed UTC
 */
export default function CommandCenterPage() {
  const router = useRouter();
  const user = useCurrentUser();

  // Если у пользователя нет прав на аналитику — редирект на дашборд.
  useEffect(() => {
    if (user && !user.permissions.includes("analytics.read")) {
      router.replace("/app/dashboard");
    }
  }, [user, router]);

  return (
    <>
      <DecisionTabs />
      <Suspense fallback={<DashboardPageSkeleton />}>
        <DecisionCenter />
      </Suspense>
    </>
  );
}
