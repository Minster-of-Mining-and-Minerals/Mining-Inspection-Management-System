"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, Crown, List, Map as MapIcon, Plus, Search, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Loading01 from "@/features/template/component/Loading/Loading01";
import { usePermissions } from "@/hooks/usePermissions";
import { useGetTeamsQuery } from "@/redux/api/teamApi";
import { memberName } from "@/redux/types/team";
import { TeamDialog } from "./TeamDialogs";
import { SectorFilter } from "@/components/common/SectorFilter";
import TeamsMap from "./TeamsMap";

/** Teams: cards with current members and how many licenses each covers; or a map of the areas each team covers. */
export default function TeamsList() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const view = sp.get("view") === "map" ? "map" : "list";
  const setView = (v: "list" | "map") => router.replace(v === "map" ? `${pathname}?view=map` : pathname, { scroll: false });
  const { check } = usePermissions();
  const canCreate = check({ allPermissions: ["TEAMS:CREATE"] });
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data, isLoading, isFetching, isError } = useGetTeamsQuery({
    search: debounced || undefined,
    is_active: showInactive ? undefined : true,
    limit: 100,
  });
  const teams = data?.data ?? [];

  if (isLoading) return <Loading01 />;

  // List | Map (full width on a phone)
  const viewSwitch = (
    <div className="flex w-full overflow-hidden rounded-md border border-slate-300 sm:w-auto" role="group" aria-label="View">
      {(
        [
          ["list", "List", List],
          ["map", "Map", MapIcon],
        ] as const
      ).map(([k, label, Icon]) => (
        <button
          key={k}
          type="button"
          aria-pressed={view === k}
          onClick={() => setView(k)}
          className={`flex h-9 flex-1 items-center justify-center gap-1.5 px-3 text-sm font-medium sm:flex-none ${view === k ? "bg-primary text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}
        >
          <Icon className="h-4 w-4" aria-hidden="true" /> {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Row 1: the title and the page's one main action */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-primary">Teams</h1>
          <p className="text-sm text-slate-500">
            {view === "map" ? "Which areas each team covers, and how far they are." : "Inspection teams, their members and the licenses each team covers."}
          </p>
        </div>
        {canCreate && (
          <Button onClick={() => setCreating(true)} className="shrink-0 gap-2" aria-label="New team">
            <Plus className="h-4 w-4" /> <span className="hidden sm:inline">New team</span>
          </Button>
        )}
      </div>

      {/* Row 2: one toolbar. List: switch · search · sector · inactive. Map: switch · sector, then the map's own search and filters */}
      {view === "map" ? (
        <TeamsMap
          lead={
            <>
              {viewSwitch}
              <SectorFilter className="order-last w-full sm:order-none sm:w-44" />
            </>
          }
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {viewSwitch}
          <div className="relative min-w-0 flex-1 sm:max-w-[16rem]">
            <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input aria-label="Search team or member" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Team or member" className="bg-white pl-9" />
          </div>
          <SectorFilter className="order-last w-full sm:order-none sm:w-44" />
          <button
            type="button"
            aria-pressed={showInactive}
            onClick={() => setShowInactive((v) => !v)}
            className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-medium ${showInactive ? "border-primary bg-primary/10 text-primary" : "border-slate-300 bg-white text-slate-600 hover:border-slate-400"}`}
          >
            {showInactive && <Check className="h-4 w-4" aria-hidden="true" />} Inactive teams
          </button>
        </div>
      )}

      {view === "map" ? null : isError ? (
        <p className="py-10 text-center text-red-600">Could not load teams.</p>
      ) : teams.length === 0 ? (
        <p className="py-10 text-center text-sm text-slate-500">No teams found.</p>
      ) : (
        <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 ${isFetching ? "opacity-60" : ""}`}>
          {teams.map((t) => (
            <button
              key={t.team_id}
              type="button"
              onClick={() => router.push(`/teams/${t.team_id}`)}
              className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-primary"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-primary">{t.name}</p>
                  {t.description && <p className="line-clamp-1 text-xs text-slate-500">{t.description}</p>}
                </div>
                {!t.is_active && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">Inactive</span>}
              </div>
              <ul className="space-y-1 text-sm">
                {t.members.length === 0 && <li className="italic text-slate-400">No members</li>}
                {t.members.map((m) => (
                  <li key={m.team_member_id} className="flex items-center gap-2">
                    {m.role === "leader" ? <Crown className="h-3.5 w-3.5 text-golden-deep" /> : <Users className="h-3.5 w-3.5 text-slate-300" />}
                    <span className="text-slate-800">{memberName(m)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-auto border-t pt-2 text-xs text-slate-500">
                {t.license_count ?? 0} license{t.license_count === 1 ? "" : "s"}
              </p>
            </button>
          ))}
        </div>
      )}

      <TeamDialog open={creating} team={null} onClose={() => setCreating(false)} />
    </div>
  );
}
