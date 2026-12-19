"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, Copy, Crown, List, Map as MapIcon, Plus, Search, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Loading01 from "@/features/template/component/Loading/Loading01";
import { usePermissions } from "@/hooks/usePermissions";
import { useGetTeamsQuery } from "@/redux/api/teamApi";
import { useGetRoundsQuery } from "@/redux/api/roundApi";
import { memberName } from "@/redux/types/team";
import { TeamDialog } from "./TeamDialogs";
import { SectorFilter, useSectorFilter } from "@/components/common/SectorFilter";
import { CopyTeamsDialog, RoundChip } from "@/features/inspections/component/RoundDialogs";
import TeamsMap from "./TeamsMap";

/**
 * Teams of one inspection round (each round has its own): cards with current members and how many licenses each covers;
 * or a map of the areas each team covers.
 */
export default function TeamsList() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const view = sp.get("view") === "map" ? "map" : "list";
  const roundParam = sp.get("round");
  const go = (next: { view?: "list" | "map"; round?: string | null }) => {
    // The map's own filters are kept only while on the map
    const q = new URLSearchParams(next.view ? "" : sp.toString());
    if ((next.view ?? view) === "map") q.set("view", "map");
    const r = next.round !== undefined ? next.round : roundParam;
    if (r) q.set("round", r);
    else q.delete("round");
    const s = q.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  const setView = (v: "list" | "map") => go({ view: v });
  const { check } = usePermissions();
  const { isCentral, filtering } = useSectorFilter();
  const allSectors = isCentral && !filtering;
  const { data: rounds = [], isLoading: roundsLoading } = useGetRoundsQuery();
  // Rounds to choose from; the sector's current one first shown. With all sectors: teams of every round
  const roundOptions = allSectors ? rounds.filter((r) => r.number > 1 || r.teams > 0) : rounds;
  const round = roundParam === "all" ? null : (rounds.find((r) => r.round_id === roundParam) ?? (allSectors ? null : (rounds.find((r) => r.is_current) ?? rounds[0] ?? null)));
  const roundOpen = round?.status !== "closed";
  const canCreate = check({ allPermissions: ["TEAMS:CREATE"] }) && roundOpen;
  const canCopy = !!round && roundOpen && check({ allPermissions: ["ROUNDS:UPDATE", "TEAMS:CREATE", "TEAMS:MANAGE_MEMBERS"] }) && rounds.some((r) => r.round_id !== round.round_id && r.sector_node_id === round.sector_node_id && r.teams > 0);
  const [copying, setCopying] = useState(false);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data, isLoading, isFetching, isError } = useGetTeamsQuery(
    { search: debounced || undefined, is_active: showInactive ? undefined : true, round_id: round?.round_id, limit: 100 },
    { skip: roundsLoading },
  );
  const teams = data?.data ?? [];

  if (isLoading || roundsLoading) return <Loading01 />;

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

  // Which round's teams (nothing to choose with a single round)
  const roundSelect = roundOptions.length > 1 && (
    <select
      aria-label="Round"
      className="order-last h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm font-medium text-slate-800 sm:order-none sm:w-auto sm:max-w-60"
      value={round?.round_id ?? "all"}
      onChange={(e) => go({ round: e.target.value })}
    >
      <option value="all">All rounds</option>
      {roundOptions.map((r) => (
        <option key={r.round_id} value={r.round_id}>
          {r.name}
          {allSectors ? ` · ${r.sector_name}` : ""}
          {r.is_current ? " (current)" : r.status === "closed" ? " (closed)" : ""}
        </option>
      ))}
    </select>
  );

  return (
    <div className="space-y-4">
      {/* Row 1: the title and the page's one main action */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold text-primary">
            Teams{round && roundOptions.length > 1 ? ` · ${round.name}` : ""}
            {round && roundOptions.length > 1 && <RoundChip state={round.state} />}
          </h1>
          <p className="text-sm text-slate-500">
            {view === "map" ? "Which areas each team covers, and how far they are." : "Inspection teams, their members and the licenses each team covers."}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {canCopy && (
            <Button variant="outline" onClick={() => setCopying(true)} className="gap-2" aria-label="Copy teams from another round">
              <Copy className="h-4 w-4" /> <span className="hidden sm:inline">Copy teams</span>
            </Button>
          )}
          {canCreate && (
            <Button onClick={() => setCreating(true)} className="gap-2" aria-label="New team">
              <Plus className="h-4 w-4" /> <span className="hidden sm:inline">New team</span>
            </Button>
          )}
        </div>
      </div>

      {/* Row 2: one toolbar. List: switch · search · sector · inactive. Map: switch · sector, then the map's own search and filters */}
      {view === "map" ? (
        <TeamsMap
          roundId={round?.round_id}
          lead={
            <>
              {viewSwitch}
              {roundSelect}
              <SectorFilter className="order-last w-full sm:order-none sm:w-44" />
            </>
          }
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {viewSwitch}
          {roundSelect}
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
        <p className="py-10 text-center text-sm text-slate-500">
          {round && !round.teams ? `${round.name} has no teams yet.${canCopy ? " Copy them from another round, or add new ones." : ""}` : "No teams found."}
        </p>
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
                  {!round && roundOptions.length > 1 && (
                    <p className="text-xs font-medium text-slate-600">
                      {t.round?.name}
                      {allSectors && t.sector ? ` · ${t.sector.name}` : ""}
                    </p>
                  )}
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

      <TeamDialog open={creating} team={null} round={round} onClose={() => setCreating(false)} />
      {copying && round && <CopyTeamsDialog round={round} rounds={rounds} onClose={() => setCopying(false)} />}
    </div>
  );
}
