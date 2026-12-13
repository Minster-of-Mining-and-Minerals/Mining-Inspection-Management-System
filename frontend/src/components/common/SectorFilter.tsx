"use client";

/**
 * The sector filter of the central admin's pages (dashboard, teams, companies, inspections,
 * schedules, checklists, users, roles): all sectors, or one.
 *
 * It is one setting for the whole app (lib/sectorSelection.ts), sent to the API as X-Sector-Id, so
 * every page shows the same sector until it is changed. Sector users never see it: the backend
 * limits them to their own sector anyway.
 *
 * The list is grouped: institutions (Ministry of Mines, GIE, MIDI…) and regions, which carry a
 * code in their name such as "OROMIA (ET-OR)". It can be searched by name or code.
 */
import { useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useLocale } from "next-intl";
import { useDispatch } from "react-redux";
import { Check, ChevronDown, Search } from "lucide-react";
import { baseApi } from "@/redux/baseApi";
import { useGetSectorNodesQuery } from "@/redux/api/sectorNodeApi";
import { setSelectedSectorId, useSelectedSectorId } from "@/lib/sectorSelection";
import { localizedName } from "@/utils/localizedName";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { FilterField } from "@/types/tableLayout";

const ALL = "all";

/** A region's code at the end of its name: "OROMIA (ET-OR)" → "ET-OR" */
const CODE = /\s*\(([A-Z]{2}-[A-Z]{2,3})\)\s*$/;
/** "ADDIS ABABA" → "Addis Ababa" (region names typed in capitals read better in a list) */
const tidy = (s: string) => (/[a-z]/.test(s) || !/[A-Z]/.test(s) ? s : s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()));

export interface SectorChoice {
  value: string;
  /** Name without the code, for the list */
  name: string;
  code: string | null;
  /** Full label (name and code), for buttons and other pages */
  label: string;
}

export function useSectorFilter() {
  const { data: session } = useSession();
  const isCentral = !!session?.user?.is_central;
  const locale = useLocale();
  const dispatch = useDispatch();
  const selected = useSelectedSectorId();
  const { data } = useGetSectorNodesQuery({ limit: 100, is_active: true }, { skip: !isCentral });

  // The sectors themselves: everything under the root
  const choices: SectorChoice[] = useMemo(
    () =>
      (data?.data ?? [])
        .filter((s) => s.parent_id)
        .map((s) => {
          const full = localizedName(s, locale);
          const code = (s.name.match(CODE) || full.match(CODE))?.[1] ?? null;
          // Regions were typed in capitals ("ADDIS ABABA (ET-AA)"); institutions keep their own spelling (GIE, MIDI)
          const bare = full.replace(CODE, "").trim();
          const name = code ? tidy(bare) : bare;
          return { value: s.sector_node_id, name, code, label: code ? `${name} (${code})` : name };
        }),
    [data, locale],
  );
  const institutions = useMemo(() => choices.filter((c) => !c.code), [choices]);
  const regions = useMemo(() => choices.filter((c) => c.code).sort((a, b) => a.name.localeCompare(b.name)), [choices]);

  const allLabel = locale === "am" ? "ሁሉም ዘርፎች" : "All sectors";
  const options = [{ label: allLabel, value: ALL }, ...[...institutions, ...regions].map((c) => ({ label: c.label, value: c.value }))];
  const value = selected ?? ALL;

  const change = (next: string) => {
    if (next === value) return;
    setSelectedSectorId(next === ALL ? null : next);
    // Every list on screen and in the cache belongs to the old choice
    dispatch(baseApi.util.resetApiState());
  };

  /** For pages built on TableLayout: shown in the filter row, not inside "Filters". Null for sector users. */
  const field: FilterField | null = isCentral
    ? { key: "sector", label: "Sector", type: "sector", inline: true, value, defaultValue: ALL, onChange: change, options }
    : null;

  return { isCentral, value, options, institutions, regions, allLabel, change, field, filtering: !!selected };
}

/** The sector filter as a searchable, grouped list. Renders nothing for sector users. */
export function SectorFilter({ className = "" }: { className?: string }) {
  const { isCentral } = useSectorFilter();
  if (!isCentral) return null;
  return <SectorSelect className={className} />;
}

export function SectorSelect({ className = "", label }: { className?: string; /** Shown inside the box, before the sector */ label?: string }) {
  const { value, institutions, regions, allLabel, change, filtering, options } = useSectorFilter();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = options.find((o) => o.value === value)?.label ?? allLabel;

  const q = query.trim().toLowerCase();
  const match = (c: SectorChoice) => !q || c.name.toLowerCase().includes(q) || c.label.toLowerCase().includes(q) || !!c.code?.toLowerCase().includes(q);
  const shownInstitutions = institutions.filter(match);
  const shownRegions = regions.filter(match);

  const pick = (next: string) => {
    setOpen(false);
    setQuery("");
    change(next);
  };

  const option = (id: string, name: string, code?: string | null) => {
    const on = id === value;
    return (
      <button
        key={id}
        type="button"
        role="option"
        aria-selected={on}
        onClick={() => pick(id)}
        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 focus:bg-slate-100 focus:outline-none ${on ? "bg-primary/5 font-semibold text-primary" : "text-slate-800"}`}
      >
        <Check className={`h-4 w-4 shrink-0 ${on ? "opacity-100" : "opacity-0"}`} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {code && <span className="rounded bg-slate-100 px-1.5 font-mono text-[11px] text-slate-600">{code}</span>}
      </button>
    );
  };

  const group = (title: string, items: SectorChoice[]) =>
    items.length ? (
      <div className="pt-1">
        <p className="px-2 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">{title}</p>
        {items.map((c) => option(c.value, c.name, c.code))}
      </div>
    ) : null;

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Sector: ${current}`}
          className={cn(
            "inline-flex h-12 min-w-0 items-center gap-2 rounded-md border bg-white px-3 text-left text-sm sm:h-9 sm:w-60",
            filtering ? "border-primary bg-primary/5 font-semibold text-primary" : "border-input text-slate-700",
            className,
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col leading-tight sm:flex-row sm:items-center sm:gap-2">
            {label && <span className="shrink-0 text-xs font-normal text-slate-500">{label}</span>}
            <span className="min-w-0 truncate sm:flex-1">{current}</span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-0">
        <div className="border-b p-2">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter picks the only match
                const all = [...shownInstitutions, ...shownRegions];
                if (e.key === "Enter" && all.length === 1) pick(all[0].value);
              }}
              placeholder={locale === "am" ? "ዘርፍ ይፈልጉ…" : "Type to find a sector…"}
              aria-label="Find a sector"
              className="h-9 w-full rounded-md border border-input pl-8 pr-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </label>
        </div>
        <div role="listbox" aria-label="Sectors" className="max-h-80 overflow-y-auto p-1">
          {!q && option(ALL, allLabel)}
          {group(locale === "am" ? "ተቋማት" : "Institutions", shownInstitutions)}
          {group(locale === "am" ? "ክልሎች" : "Regions", shownRegions)}
          {q && !shownInstitutions.length && !shownRegions.length && <p className="px-2 py-4 text-center text-sm text-slate-500">No sector matches “{query}”.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
