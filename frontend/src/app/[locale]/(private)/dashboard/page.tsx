"use client";
import { PermissionGuard } from "@/components/auth/PermissionGuard";
import { useEffect } from "react";
import { useDispatch } from "react-redux";
import { useSession } from "next-auth/react";
import { baseApi } from "@/redux/baseApi";
import { applyStartingSector, useStartingSectorPending } from "@/lib/sectorSelection";
import { usePermissions } from "@/hooks/usePermissions";
import TeamDashboard from "@/features/my-work/component/TeamDashboard";
import DirectorDashboard from "@/features/dashboard/component/DirectorDashboard";

/** Staff dashboard. Charts and totals come with the dashboard step; the submission map is first. */
function Dashboard() {
  const { data: session, status } = useSession();
  const { check } = usePermissions();
  const dispatch = useDispatch();

  // Central admin: start on the Ministry of Mines instead of all sectors (once per sign-in; they can change it)
  const startPending = useStartingSectorPending();
  const waiting = status === "loading" || (!!session?.user?.is_central && startPending);
  useEffect(() => {
    if (status !== "authenticated" || !session?.user?.is_central) return;
    // The sector changed: lists cached for "All sectors" belong to the old choice
    if (applyStartingSector()) dispatch(baseApi.util.resetApiState());
  }, [status, session?.user?.is_central, dispatch]);

  const canSeeInspections = check({ allPermissions: ["INSPECTIONS:READ_ALL"] });

  return (
    <main className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-bold text-primary">Dashboard</h1>
        <p className="text-sm text-slate-500">Welcome{session?.user?.name ? `, ${session.user.name}` : ""}.</p>
      </div>
      {waiting ? (
        <div className="h-64 animate-pulse rounded-xl bg-slate-200/60" aria-label="Loading" />
      ) : canSeeInspections ? (
        <DirectorDashboard />
      ) : (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">Inspection statistics will appear here.</p>
      )}
    </main>
  );
}

/** Staff (dashboard:view) see the overall dashboard; field teams see their team's progress. */
export default function DashboardPage() {
  const { check } = usePermissions();
  const staff = check({ anyPermissions: ["DASHBOARD:VIEW"] });
  return (
    <PermissionGuard anyPermissions={["DASHBOARD:VIEW", "INSPECTIONS:CONDUCT", "INSPECTIONS:READ_OWN"]} redirectTo="/my-tasks">
      {staff ? <Dashboard /> : <TeamDashboard />}
    </PermissionGuard>
  );
}
