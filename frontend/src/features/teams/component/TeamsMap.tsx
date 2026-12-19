"use client";

/**
 * Teams page as a map (design A): every team's license areas in the team's colour, licenses with no team
 * (RED ZONE) in grey, a list of teams with a tick box each (licenses, progress, "Only"), and filters
 * (search, status, region, license type) kept in the address. The current task is each license's latest.
 * Clicking an area shows its company, license, team and current task.
 */
import { useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useGetLicenseMapQuery } from "@/redux/api/companyApi";
import { useGetAdminAreasQuery } from "@/redux/api/adminAreaApi";
import { LICENSE_TYPE_LABEL, type LicenseType, type MapLicenseRow } from "@/redux/types/company";
import { formatCalendarDate, formatDate } from "@/utils/date";
import { MapMaximizeButton, useMapMaximize } from "@/components/common/MapMaximize";

const LicenseMap = dynamic(() => import("@/features/my-work/component/LicenseMap"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 animate-pulse bg-slate-100" />,
});

// Strong colours that stay apart from a distance; neighbours in the list get very different ones.
// Repeated when there are more teams. "No team" stays grey.
const TEAM_COLOURS = [
  "#1F4FE0", // blue
  "#FF7A00", // orange
  "#16A34A", // green
  "#E11D48", // red
  "#7E22CE", // purple
  "#EAB308", // yellow
  "#06B6D4", // cyan
  "#DB2777", // magenta
  "#92400E", // brown
  "#1E3A8A", // navy
  "#84CC16", // lime
  "#0F766E", // teal
  "#7F1D1D", // maroon
  "#65A30D", // olive
  "#F472B6", // pink
];
const NO_TEAM = "#8B949E";
// The team list scrolls without a visible scrollbar
const NO_SCROLLBAR = "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** not_submitted: its round was closed before it was submitted */
type Status = "submitted" | "in_progress" | "todo" | "overdue" | "not_submitted";
const STATUS_LABEL: Record<Status, string> = { submitted: "Submitted", in_progress: "In progress", todo: "Not started", overdue: "Overdue", not_submitted: "Not submitted" };
const STATUS_CLS: Record<Status, string> = {
  submitted: "text-[#145C2F]",
  in_progress: "text-amber-700",
  todo: "text-slate-600",
  overdue: "text-red-700",
  not_submitted: "text-slate-600",
};
// Dots in the totals strip above the map
const STATUS_DOT: Record<Status | "none", string> = { submitted: "#1B7A3E", in_progress: "#D97706", todo: "#64748B", overdue: "#B42318", not_submitted: "#475569", none: "#94A3B8" };
const statusOf = (l: MapLicenseRow): Status | null =>
  !l.task_status ? null : l.task_status === "submitted" ? "submitted" : l.task_closed ? "not_submitted" : l.task_due_at && new Date(l.task_due_at) < new Date() ? "overdue" : l.task_status;

const selectCls = (on: boolean) => `h-10 w-full rounded-md border px-2 text-sm lg:h-9 lg:w-auto ${on ? "border-primary bg-sky-50 font-semibold text-primary" : "border-slate-300 bg-white text-slate-700"}`;
const short = (name: string) => (name.length > 22 ? `${name.slice(0, 20).trim()}…` : name);

interface TeamRow {
  id: string;
  name: string;
  sector: string;
  round: string;
  colour: string;
  total: number;
  done: number;
  shown: number;
}

/** lead: controls shown first in the toolbar (the page's List | Map switch, round and sector). roundId: only that round's teams and tasks */
export default function TeamsMap({ lead, roundId }: { lead?: ReactNode; roundId?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const max = useMapMaximize();
  const get = (k: string) => sp.get(k) || "";
  const setParam = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const status = get("status") as Status | "";
  const region = get("region");
  const type = get("type") as LicenseType | "";
  const [search, setSearch] = useState("");
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const { data: regions } = useGetAdminAreasQuery({ level: "region", limit: 100 });
  const { data, isFetching, isError, refetch } = useGetLicenseMapQuery({ area_id: region || undefined, license_type: type || undefined, round_id: roundId });
  const rows = useMemo(() => data?.data ?? [], [data]);

  // Teams in a stable order (by name), each with its colour
  const colourOf = useMemo(() => {
    const ids = [...new Map(rows.filter((r) => r.team_id).map((r) => [r.team_id!, r.team_name ?? ""])).entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
    return new Map(ids.map(([id], i) => [id, TEAM_COLOURS[i % TEAM_COLOURS.length]]));
  }, [rows]);

  // Licenses after the status and search filters (the legend counts follow them)
  const term = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!status || statusOf(r) === status) &&
          (!term || r.company_name.toLowerCase().includes(term) || r.license_number.toLowerCase().includes(term)),
      ),
    [rows, status, term],
  );

  const teams = useMemo<TeamRow[]>(() => {
    const by = new Map<string, TeamRow>();
    for (const r of rows) {
      const id = r.team_id ?? "none";
      const t = by.get(id) ?? { id, name: r.team_name ?? "No team", sector: r.sector_name, round: r.team_round ?? "", colour: r.team_id ? colourOf.get(r.team_id)! : NO_TEAM, total: 0, done: 0, shown: 0 };
      t.total += 1;
      if (r.task_status === "submitted") t.done += 1;
      by.set(id, t);
    }
    for (const r of filtered) {
      const t = by.get(r.team_id ?? "none");
      if (t) t.shown += 1;
    }
    const list = [...by.values()];
    // Teams with the same name: say the sector, and when that isn't enough the round
    for (const part of ["sector", "round"] as const) {
      const count = new Map<string, number>();
      for (const t of list) count.set(t.name, (count.get(t.name) ?? 0) + 1);
      for (const t of list) if (t.id !== "none" && (count.get(t.name) ?? 0) > 1 && t[part]) t.name = `${t.name} · ${t[part]}`;
    }
    return list.sort((a, b) => (a.id === "none" ? 1 : b.id === "none" ? -1 : a.name.localeCompare(b.name, undefined, { numeric: true })));
  }, [rows, filtered, colourOf]);
  const teamName = (id: string | null) => teams.find((t) => t.id === (id ?? "none"))?.name ?? "No team";

  const visible = useMemo(() => filtered.filter((r) => !hidden.has(r.team_id ?? "none")), [filtered, hidden]);
  const mapLicenses = useMemo(
    () =>
      visible
        .filter((r) => r.boundary)
        .map((r) => ({ id: r.license_id, label: short(r.company_name), boundary: r.boundary!, color: r.team_id ? colourOf.get(r.team_id) ?? NO_TEAM : NO_TEAM, strong: true })),
    [visible, colourOf],
  );
  // Zoom to the search matches; otherwise to everything shown
  const focusIds = useMemo(() => (term ? mapLicenses.map((m) => m.id) : undefined), [term, mapLicenses]);
  const chosen = selected ? rows.find((r) => r.license_id === selected) ?? null : null;
  const withoutArea = visible.filter((r) => !r.boundary).length;
  // Totals of what the map shows now (after every filter and tick box)
  const totals = useMemo(() => {
    const by: Record<Status | "none", number> = { submitted: 0, in_progress: 0, todo: 0, overdue: 0, not_submitted: 0, none: 0 };
    for (const r of visible) by[statusOf(r) ?? "none"] += 1;
    return { licenses: visible.length, teams: new Set(visible.filter((r) => r.team_id).map((r) => r.team_id)).size, by };
  }, [visible]);

  const toggleTeam = (id: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const only = (id: string) => setHidden(new Set(teams.map((t) => t.id).filter((x) => x !== id)));
  const allTicked = hidden.size === 0;
  const noneTicked = teams.length > 0 && teams.every((t) => hidden.has(t.id));
  const anyFilter = !!(status || region || type || term || hidden.size);
  const clearAll = () => {
    setParam({ status: undefined, region: undefined, type: undefined });
    setSearch("");
    setHidden(new Set());
  };

  const filters = (
    <>
      <select aria-label="Status" className={selectCls(!!status)} value={status} onChange={(e) => setParam({ status: e.target.value || undefined })}>
        <option value="">Status: all</option>
        {(Object.keys(STATUS_LABEL) as Status[]).map((k) => (
          <option key={k} value={k}>
            {STATUS_LABEL[k]}
          </option>
        ))}
      </select>
      <select aria-label="Region" className={selectCls(!!region)} value={region} onChange={(e) => setParam({ region: e.target.value || undefined })}>
        <option value="">Region: all</option>
        {(regions?.data ?? []).map((r) => (
          <option key={r.area_id} value={r.area_id}>
            {r.name}
          </option>
        ))}
      </select>
      <select aria-label="License type" className={selectCls(!!type)} value={type} onChange={(e) => setParam({ type: e.target.value || undefined })}>
        <option value="">License type: all</option>
        {(Object.keys(LICENSE_TYPE_LABEL) as LicenseType[]).map((k) => (
          <option key={k} value={k}>
            {LICENSE_TYPE_LABEL[k]}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <div className="space-y-3">
      {/* Search + filters (a bar on a computer, a button on a phone) */}
      <div className="flex flex-wrap items-center gap-2">
        {lead}
        <div className="relative min-w-0 flex-1 sm:max-w-[16rem]">
          <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input aria-label="Search company or license" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Company or license" className="bg-white pl-9" />
        </div>
        <button
          type="button"
          onClick={() => setFiltersOpen((o) => !o)}
          className="flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-primary lg:hidden"
          aria-expanded={filtersOpen}
        >
          <SlidersHorizontal className="h-4 w-4" /> Filters
        </button>
        <div className="hidden flex-wrap items-center gap-2 lg:flex">{filters}</div>
        {anyFilter && (
          <button type="button" onClick={clearAll} className="flex items-center gap-1 text-sm text-primary hover:underline">
            <X className="h-4 w-4" /> Clear all
          </button>
        )}
      </div>
      {filtersOpen && <div className="grid gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2 lg:hidden">{filters}</div>}

      {isError ? (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-6 text-center text-sm text-red-800">
          Could not load the map.{" "}
          <button type="button" className="font-semibold underline" onClick={() => refetch()}>
            Retry
          </button>
        </p>
      ) : (
        <div className="flex flex-col gap-3 lg:grid lg:h-[calc(100vh-15rem)] lg:min-h-[520px] lg:grid-cols-[300px_minmax(0,1fr)]">
          {/* Legend: teams with licenses and progress; click to show / hide */}
          <aside aria-label="Teams" className="order-1 flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:order-none">
            <label className="flex cursor-pointer items-center gap-2.5 border-b px-4 py-2.5">
              <input
                type="checkbox"
                className="h-4 w-4 flex-none accent-primary"
                checked={allTicked}
                // Partly ticked: some teams hidden
                ref={(el) => {
                  if (el) el.indeterminate = !allTicked && !noneTicked;
                }}
                onChange={() => setHidden(allTicked ? new Set(teams.map((t) => t.id)) : new Set())}
                aria-label="All teams"
              />
              <span className="text-sm font-semibold text-slate-900">All teams</span>
              <span className="ml-auto text-xs text-slate-500">
                {teams.length - teams.filter((t) => hidden.has(t.id)).length} of {teams.length} shown
              </span>
            </label>
            <ul className={`flex gap-2 overflow-x-auto p-2 lg:flex-1 lg:flex-col lg:gap-0.5 lg:overflow-y-auto ${NO_SCROLLBAR}`}>
              {teams.map((t) => {
                const off = hidden.has(t.id);
                const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
                return (
                  <li key={t.id} className="flex-none lg:flex-auto">
                    <div className={`flex items-center gap-2 rounded-lg border px-2 py-2 hover:bg-slate-50 lg:border-transparent ${off ? "border-slate-200 opacity-50" : "border-slate-300 bg-white"}`}>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left">
                        <input type="checkbox" className="h-4 w-4 flex-none accent-primary" checked={!off} onChange={() => toggleTeam(t.id)} aria-label={`Show ${t.name}`} />
                        <span
                          className="h-3.5 w-3.5 flex-none rounded"
                          style={t.id === "none" ? { background: `repeating-linear-gradient(45deg, ${NO_TEAM} 0 3px, #fff 3px 6px)`, border: `1px solid ${NO_TEAM}` } : { background: t.colour }}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-slate-900">
                            {t.name}
                          </span>
                          <span className={`block text-[11px] ${t.id === "none" ? "text-red-700" : "text-slate-500"}`}>
                            {t.id === "none"
                              ? `${t.total} license${t.total === 1 ? "" : "s"} not assigned`
                              : `${t.total} license${t.total === 1 ? "" : "s"} · ${t.done} done${status || term ? ` · ${t.shown} shown` : ""}`}
                          </span>
                          {t.id !== "none" && (
                            <span className="mt-1 hidden h-1 overflow-hidden rounded-full bg-slate-200 lg:block" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${t.name} done`}>
                              <span className="block h-full bg-[#1B7A3E]" style={{ width: `${pct}%` }} />
                            </span>
                          )}
                        </span>
                      </label>
                      <button type="button" onClick={() => only(t.id)} className="hidden flex-none text-[11px] font-semibold text-primary hover:underline lg:inline">
                        Only
                      </button>
                    </div>
                  </li>
                );
              })}
              {!teams.length && <li className="px-3 py-6 text-center text-sm text-slate-500">{isFetching ? "Loading…" : "No licenses match."}</li>}
            </ul>
            <p className="hidden border-t px-3 py-2 text-[11px] text-slate-500 lg:block">Tick the teams to show on the map · “Only” shows one team</p>
          </aside>

          {/* Map */}
          <div className={`relative order-2 isolate flex h-[52vh] min-h-[340px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:order-none lg:h-auto ${max.frameClass}`}>
            {/* Totals of what the map shows */}
            <div className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-slate-200 px-3 py-2 sm:px-4" aria-live="polite">
              <p className="text-sm text-slate-700">
                <span className="mr-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">On the map</span>
                <b className="text-base text-primary">{totals.licenses}</b> license{totals.licenses === 1 ? "" : "s"} · <b className="text-base text-primary">{totals.teams}</b> team{totals.teams === 1 ? "" : "s"}
              </p>
              {totals.licenses > 0 && (
                <>
                  <span className="hidden h-5 w-px bg-slate-200 sm:block" aria-hidden="true" />
                  <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700" aria-label="By status">
                    {([...(Object.keys(STATUS_LABEL) as Status[]), "none"] as const).map((k) =>
                      totals.by[k] ? (
                        <li key={k} className="flex items-center gap-1.5 whitespace-nowrap">
                          <span className="h-2 w-2 flex-none rounded-full" style={{ background: STATUS_DOT[k] }} aria-hidden="true" />
                          <b className="text-slate-900">{totals.by[k]}</b> {k === "none" ? "No inspection" : STATUS_LABEL[k]}
                        </li>
                      ) : null,
                    )}
                  </ul>
                </>
              )}
              {(isFetching || withoutArea > 0) && (
                <span className="text-[11px] text-slate-500 sm:ml-auto">{isFetching ? "Loading…" : `${withoutArea} ha${withoutArea === 1 ? "s" : "ve"} no mapped area`}</span>
              )}
            </div>
            <div className="relative min-h-0 flex-1 bg-slate-100">
            <LicenseMap
              className="absolute inset-0"
              ariaLabel={`Map of ${mapLicenses.length} license areas, coloured by team`}
              licenses={mapLicenses}
              selectedId={selected}
              onSelect={setSelected}
              focusIds={focusIds}
              fit="all"
            />
            <MapMaximizeButton {...max} className="absolute right-3 top-[86px] z-10" />
            {!noneTicked && !isFetching && visible.length > 0 && mapLicenses.length === 0 && (
              <span className="absolute left-1/2 top-1/2 z-10 w-[min(320px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white/95 px-4 py-2 text-center text-sm font-semibold text-slate-700 shadow">
                None of these {visible.length} license{visible.length === 1 ? " has" : "s have"} a mapped area yet.
              </span>
            )}
            {noneTicked && (
              <span className="absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white/95 px-4 py-2 text-sm font-semibold text-slate-700 shadow">No team selected. Tick a team in the list.</span>
            )}
            {chosen && <AreaCard l={chosen} team={teamName(chosen.team_id)} colour={chosen.team_id ? colourOf.get(chosen.team_id) ?? NO_TEAM : NO_TEAM} onClose={() => setSelected(null)} />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The chosen area: company, license, team and its current task. */
function AreaCard({ l, team, colour, onClose }: { l: MapLicenseRow; team: string; colour: string; onClose: () => void }) {
  const st = statusOf(l);
  return (
    <div className="absolute bottom-3 left-3 z-10 w-[min(320px,calc(100%-1.5rem))] rounded-xl bg-white p-3 text-sm shadow-lg" role="dialog" aria-label={l.company_name}>
      <button type="button" aria-label="Close" onClick={onClose} className="absolute right-2 top-2 rounded p-1 text-slate-400 hover:text-slate-700">
        <X className="h-4 w-4" />
      </button>
      <p className="pr-6 font-semibold text-slate-900">{l.company_name}</p>
      <p className="text-xs text-slate-500">
        {l.license_number} · {LICENSE_TYPE_LABEL[l.license_type]}
        {l.region ? ` · ${l.region}` : ""}
      </p>
      <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: colour }} aria-hidden="true" />
        <b className="text-slate-800">{team}</b>
        {st && (
          <>
            <span className="text-slate-400">·</span>
            <span className={`font-semibold ${STATUS_CLS[st]}`}>{STATUS_LABEL[st]}</span>
            <span className="text-slate-500">
              {st === "submitted" && l.task_submitted_at ? `on ${formatDate(l.task_submitted_at)}` : l.task_due_at ? `· due ${formatDate(l.task_due_at)}` : ""}
            </span>
          </>
        )}
        {!st && <span className="text-slate-500">· no task yet</span>}
      </p>
      {l.task_round && <p className="text-[11px] text-slate-500">Given {formatCalendarDate(l.task_round)}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {l.task_id && (
          <Link href={`/inspections/${l.task_id}`} className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary/90">
            Open inspection
          </Link>
        )}
        {l.team_id && (
          <Link href={`/teams/${l.team_id}`} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-slate-50">
            Open team
          </Link>
        )}
        <Link href={`/companies/${l.company_id}`} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-slate-50">
          Company
        </Link>
      </div>
    </div>
  );
}
