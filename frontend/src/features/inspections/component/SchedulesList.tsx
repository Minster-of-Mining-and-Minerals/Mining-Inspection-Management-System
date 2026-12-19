"use client";

/**
 * Schedules, grouped by inspection round. A round has its own teams and schedules; here it is added,
 * renamed, closed and reopened, and its progress is shown. (Rules: backend services/roundService.js.)
 */
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarClock, ChevronDown, ChevronRight, Copy, Lock, LockOpen, MoreHorizontal, Pencil, Plus, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Loading01 from "@/features/template/component/Loading/Loading01";
import { usePermissions } from "@/hooks/usePermissions";
import { useGetSchedulesQuery } from "@/redux/api/inspectionApi";
import { useDeleteRoundMutation, useGetRoundsQuery, useReopenRoundMutation, useUpdateRoundMutation } from "@/redux/api/roundApi";
import type { Schedule } from "@/redux/types/inspection";
import type { InspectionRound } from "@/redux/types/round";
import { formatCalendarDate, formatDate } from "@/utils/date";
import { SectorFilter, useSectorFilter } from "@/components/common/SectorFilter";
import { ScheduleFormDialog } from "./ScheduleFormDialog";
import { CloseRoundDialog, CopyTeamsDialog, NewRoundDialog, RenameRoundDialog, RoundChip, count, errorText } from "./RoundDialogs";
import { describeDue, describeFrequency, describeTarget } from "./taskUi";

const STATUS_CHIP: Record<Schedule["status"], string> = {
  active: "bg-green-100 text-green-800",
  paused: "bg-amber-100 text-amber-800",
  ended: "bg-slate-100 text-slate-600",
};

type DialogKind = "copy" | "rename" | "close";

export default function SchedulesList() {
  const router = useRouter();
  const { check } = usePermissions();
  const canCreate = check({ allPermissions: ["ROUNDS:CREATE"] });
  const canUpdate = check({ allPermissions: ["ROUNDS:UPDATE"] });
  const canDelete = check({ allPermissions: ["ROUNDS:DELETE"] });
  const canCopy = check({ allPermissions: ["TEAMS:CREATE", "TEAMS:MANAGE_MEMBERS"] });
  const { isCentral, filtering } = useSectorFilter();
  const allSectors = isCentral && !filtering;

  const { data: rounds = [], isLoading: roundsLoading, isError: roundsError } = useGetRoundsQuery();
  const { data: schedules = [], isLoading, isError } = useGetSchedulesQuery();
  const [creating, setCreating] = useState(false);
  const [addingTo, setAddingTo] = useState<InspectionRound | null>(null);
  const [dialog, setDialog] = useState<{ kind: DialogKind; round: InspectionRound } | null>(null);

  const byRound = useMemo(() => {
    const m = new Map<string, Schedule[]>();
    for (const s of schedules) m.set(s.round_id, [...(m.get(s.round_id) ?? []), s]);
    return m;
  }, [schedules]);
  // Every sector has a Round 1: with all sectors shown, only rounds something was done in
  const shown = allSectors ? rounds.filter((r) => r.number > 1 || r.teams > 0 || r.schedules > 0) : rounds;

  if (isLoading || roundsLoading) return <Loading01 />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="text-2xl font-bold text-primary">Inspection schedules</h1>
          <p className="text-sm text-slate-500">Work is done in rounds. Each round has its own teams, and its schedules give the licenses their inspection tasks.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SectorFilter />
          {canCreate && (
            <Button className="gap-2" onClick={() => (allSectors ? toast.info("Choose the sector of the round first, in the sector filter next to this button.") : setCreating(true))}>
              <Plus className="h-4 w-4" /> New round
            </Button>
          )}
        </div>
      </div>

      {isError || roundsError ? (
        <p className="py-10 text-center text-red-600">Could not load the schedules.</p>
      ) : shown.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 px-4 py-12 text-center text-sm text-slate-500">
          <CalendarClock className="mx-auto mb-2 h-8 w-8 text-slate-300" />
          No rounds yet. Add one, make its teams, then add a schedule to give them their tasks.
        </div>
      ) : (
        shown.map((r) => (
          <RoundCard
            key={r.round_id}
            round={r}
            schedules={byRound.get(r.round_id) ?? []}
            showSector={allSectors}
            can={{ create: canCreate, update: canUpdate, delete: canDelete, copy: canUpdate && canCopy }}
            onAddSchedule={() => setAddingTo(r)}
            onDialog={(kind) => setDialog({ kind, round: r })}
          />
        ))
      )}

      {creating && <NewRoundDialog rounds={rounds} canCopy={canCopy} onClose={() => setCreating(false)} />}
      {addingTo && <ScheduleFormDialog round={addingTo} onClose={() => setAddingTo(null)} onSaved={(id) => router.push(`/schedules/${id}`)} />}
      {dialog?.kind === "copy" && <CopyTeamsDialog round={dialog.round} rounds={rounds} onClose={() => setDialog(null)} />}
      {dialog?.kind === "rename" && <RenameRoundDialog round={dialog.round} onClose={() => setDialog(null)} />}
      {dialog?.kind === "close" && <CloseRoundDialog round={dialog.round} onClose={() => setDialog(null)} />}
    </div>
  );
}

function RoundCard({
  round: r,
  schedules,
  showSector,
  can,
  onAddSchedule,
  onDialog,
}: {
  round: InspectionRound;
  schedules: Schedule[];
  showSector: boolean;
  can: { create: boolean; update: boolean; delete: boolean; copy: boolean };
  onAddSchedule: () => void;
  onDialog: (kind: DialogKind) => void;
}) {
  const router = useRouter();
  const closed = r.status === "closed";
  const [open, setOpen] = useState(!closed);
  const [reopen, { isLoading: reopening }] = useReopenRoundMutation();
  const [deleteRound] = useDeleteRoundMutation();

  const onReopen = async () => {
    if (!window.confirm(`Reopen ${r.name}? Teams can fill in and submit its unfinished inspections again. Its schedules stay ended until you restart them.`)) return;
    try {
      toast.success((await reopen(r.round_id).unwrap()).message);
      setOpen(true);
    } catch (e) {
      toast.error(errorText(e, "Could not reopen the round."));
    }
  };
  const onDelete = async () => {
    if (!window.confirm(`Delete ${r.name}, with its ${count(r.teams, "team")} and ${count(r.schedules, "schedule")}? It has no inspections.`)) return;
    try {
      toast.success((await deleteRound(r.round_id).unwrap()).message);
    } catch (e) {
      toast.error(errorText(e, "Could not delete the round."));
    }
  };

  return (
    <section aria-label={r.name} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2">
              <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-w-0 items-center gap-1.5 text-left text-lg font-bold text-primary">
                {open ? <ChevronDown className="h-5 w-5 shrink-0 text-slate-400" /> : <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />}
                <span className="[overflow-wrap:anywhere]">
                  {r.name}
                  {showSector && <span className="font-semibold text-slate-500"> · {r.sector_name}</span>}
                </span>
              </button>
              <RoundChip state={r.state} />
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              {count(r.teams, "team")} · {r.people} {r.people === 1 ? "person" : "people"} · {count(r.licenses, "license")}
              {closed && r.closed_at && ` · closed ${formatDate(r.closed_at)}${r.closed_by_name ? ` by ${r.closed_by_name}` : ""}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => router.push(`/teams?round=${r.round_id}`)}>
              <Users className="h-4 w-4" /> Teams
            </Button>
            {can.create && !closed && (
              <Button size="sm" className="gap-1.5" onClick={onAddSchedule}>
                <Plus className="h-4 w-4" /> Add schedule
              </Button>
            )}
            {can.update && closed && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={onReopen} disabled={reopening}>
                <LockOpen className="h-4 w-4" /> Reopen
              </Button>
            )}
            {can.update && !closed && r.total > 0 && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => onDialog("close")}>
                <Lock className="h-4 w-4" /> Close round
              </Button>
            )}
            {(can.update || (can.delete && r.total === 0)) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" aria-label={`More for ${r.name}`}>
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {can.update && (
                    <DropdownMenuItem onSelect={() => onDialog("rename")}>
                      <Pencil className="h-4 w-4" /> Rename
                    </DropdownMenuItem>
                  )}
                  {can.copy && !closed && (
                    <DropdownMenuItem onSelect={() => onDialog("copy")}>
                      <Copy className="h-4 w-4" /> Copy teams from another round
                    </DropdownMenuItem>
                  )}
                  {can.delete && r.total === 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-red-600" onSelect={onDelete}>
                        <Trash2 className="h-4 w-4 text-red-500" /> Delete round
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        {r.total > 0 && <RoundProgress round={r} />}
        {r.is_previous && <FinishedSwitch round={r} disabled={!can.update} />}
      </header>

      {open &&
        (schedules.length === 0 ? (
          <p className="border-t border-slate-200 px-4 py-6 text-center text-sm text-slate-500">
            {closed
              ? "This round had no schedules."
              : r.licenses === 0
                ? "No schedules yet. First give the round’s teams their licenses, then add a schedule."
                : "No schedules yet. Add one to give the teams their inspection tasks."}
          </p>
        ) : (
          <ScheduleTable schedules={schedules} />
        ))}
    </section>
  );
}

/** Submitted, in progress and not started of the round's inspections. */
function RoundProgress({ round: r }: { round: InspectionRound }) {
  const pct = (n: number) => `${(n / r.total) * 100}%`;
  return (
    <div className="space-y-1.5">
      <div
        className="flex h-2 overflow-hidden rounded-full bg-slate-200"
        role="progressbar"
        aria-label={`${r.name}: submitted`}
        aria-valuenow={Math.round((r.submitted / r.total) * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span className="h-full bg-green-600" style={{ width: pct(r.submitted) }} />
        <span className="h-full bg-amber-500" style={{ width: pct(r.in_progress) }} />
      </div>
      <p className="text-xs text-slate-600">
        <b className="text-slate-900">
          {r.submitted} of {r.total}
        </b>{" "}
        submitted
        {r.status === "closed" ? (
          r.todo + r.in_progress > 0 && ` · ${r.todo + r.in_progress} not submitted`
        ) : (
          <>
            {" "}
            · {r.in_progress} in progress · {r.todo} not started
          </>
        )}
        {r.overdue > 0 && <span className="font-semibold text-red-600"> · {r.overdue} overdue</span>}
        {r.to_update > 0 && <span className="font-semibold text-amber-800"> · {r.to_update} open for update</span>}
      </p>
    </div>
  );
}

/** Previous rounds: do inspectors still see what they finished? */
function FinishedSwitch({ round: r, disabled }: { round: InspectionRound; disabled: boolean }) {
  const [updateRound, { isLoading }] = useUpdateRoundMutation();
  const id = `finished-${r.round_id}`;
  const change = async () => {
    try {
      toast.success((await updateRound({ id: r.round_id, data: { show_finished: !r.show_finished } }).unwrap()).message);
    } catch (e) {
      toast.error(errorText(e, "Could not change it."));
    }
  };
  return (
    <div className="flex items-start gap-3 rounded-lg bg-slate-50 px-3 py-2.5">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={r.show_finished}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        disabled={disabled || isLoading}
        onClick={change}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60 ${r.show_finished ? "bg-primary" : "bg-slate-300"}`}
      >
        <span aria-hidden="true" className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${r.show_finished ? "translate-x-5" : ""}`} />
      </button>
      <label htmlFor={id} className="min-w-0 text-sm">
        <span id={`${id}-label`} className="font-medium text-slate-900">
          Inspectors can see their finished inspections
        </span>
        <span id={`${id}-hint`} className="block text-xs text-slate-600">
          {r.show_finished
            ? "On: each team still sees what it submitted in this round."
            : r.status === "closed"
              ? "Off: this round is hidden from inspectors, except inspections you open for correction."
              : "Off: an inspection of this round disappears from the inspector’s list as soon as it is submitted. Work still to do stays visible."}
        </span>
      </label>
    </div>
  );
}

function ScheduleTable({ schedules }: { schedules: Schedule[] }) {
  const router = useRouter();
  return (
    <div className="overflow-x-auto border-t border-slate-200">
      <table className="w-full min-w-[820px] text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="px-4 py-2 font-medium">Schedule</th>
            <th className="px-4 py-2 font-medium">How often</th>
            <th className="px-4 py-2 font-medium">Licenses</th>
            <th className="px-4 py-2 font-medium">Latest tasks</th>
            <th className="px-4 py-2 font-medium">Next</th>
            <th className="px-4 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {schedules.map((s) => {
            const c = s.current;
            const pct = c && c.total ? Math.round((c.submitted / c.total) * 100) : 0;
            return (
              <tr key={s.schedule_id} className="cursor-pointer hover:bg-slate-50" onClick={() => router.push(`/schedules/${s.schedule_id}`)}>
                <td className="px-4 py-3">
                  <p className="font-semibold text-primary">{s.name}</p>
                  <p className="text-xs text-slate-500">{s.form?.name}</p>
                </td>
                <td className="px-4 py-3 text-slate-700">
                  {describeFrequency(s)}
                  <span className="block text-xs text-slate-500">{describeDue(s.due_days)}</span>
                </td>
                <td className="px-4 py-3 text-slate-700">
                  {s.license_count}
                  <span className="block text-xs text-slate-500">{describeTarget(s)}</span>
                </td>
                <td className="px-4 py-3">
                  {c ? (
                    <div className="w-40 space-y-1">
                      <p className="text-xs text-slate-600">
                        {formatCalendarDate(c.occurrence_date)}: <strong>{c.submitted}</strong> / {c.total} submitted
                      </p>
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Submitted" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                        <div className="h-full bg-green-600" style={{ width: `${pct}%` }} />
                      </div>
                      {c.overdue > 0 && <p className="text-xs font-medium text-red-600">{c.overdue} overdue</p>}
                    </div>
                  ) : (
                    <span className="text-xs text-slate-400">No tasks yet</span>
                  )}
                </td>
                <td className="px-4 py-3 text-xs text-slate-600">{s.next_dates[0] ? formatCalendarDate(s.next_dates[0]) : "—"}</td>
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_CHIP[s.status]}`}>{s.status}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
