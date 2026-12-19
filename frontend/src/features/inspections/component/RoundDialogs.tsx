"use client";

/** Dialogs of inspection rounds: new round, copy teams, rename, close. And the round's state chip. */
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCloseRoundMutation, useCopyRoundTeamsMutation, useCreateRoundMutation, useUpdateRoundMutation } from "@/redux/api/roundApi";
import { ROUND_STATE_LABEL, type InspectionRound, type RoundCopy, type RoundState } from "@/redux/types/round";

export const errorText = (e: unknown, fallback: string) => (e as { data?: { message?: string } })?.data?.message || fallback;
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const STATE_CLASS: Record<RoundState, string> = {
  current: "bg-green-100 text-green-800",
  previous: "bg-sky-100 text-sky-900",
  closed: "bg-slate-200 text-slate-700",
  not_started: "bg-amber-100 text-amber-900",
};

export function RoundChip({ state }: { state: RoundState }) {
  return <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATE_CLASS[state]}`}>{ROUND_STATE_LABEL[state]}</span>;
}

const selectClass = "h-9 w-full rounded-md border border-input bg-white px-3 text-sm";

function RoundOptions({ rounds }: { rounds: InspectionRound[] }) {
  return (
    <>
      {rounds.map((r) => (
        <option key={r.round_id} value={r.round_id}>
          {r.name} ({count(r.teams, "team")})
        </option>
      ))}
    </>
  );
}

/** Name, and which teams it starts with. `rounds`: the sector's rounds, newest first. */
export function NewRoundDialog({ rounds, canCopy, onClose, onCreated }: { rounds: InspectionRound[]; canCopy: boolean; onClose: () => void; onCreated?: (round: InspectionRound) => void }) {
  const withTeams = rounds.filter((r) => r.teams > 0);
  const [createRound, { isLoading }] = useCreateRoundMutation();
  const [name, setName] = useState(`Round ${(rounds[0]?.number ?? 0) + 1}`);
  const [copy, setCopy] = useState<RoundCopy>(canCopy && withTeams.length ? "members" : "none");
  const [from, setFrom] = useState(withTeams[0]?.round_id ?? "");

  const save = async () => {
    if (name.trim().length < 2) return toast.error("Give the round a name.");
    try {
      const r = await createRound({ name: name.trim(), copy, ...(copy !== "none" && { copy_from: from }) }).unwrap();
      toast.success(r.message);
      onCreated?.(r.data);
      onClose();
    } catch (e) {
      toast.error(errorText(e, "Could not add the round."));
    }
  };

  const options: [RoundCopy, string, string][] = [
    ["members", "Copy the teams with their people", "You then give each team its licenses for this round."],
    ["members_licenses", "Copy the teams with their people and licenses", "Best when most teams go to the same places again."],
    ["none", "Start without teams", "You make every team yourself."],
  ];

  return (
    <Dialog open onOpenChange={(o) => !o && !isLoading && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New round</DialogTitle>
          <DialogDescription>A round has its own teams and schedules. Earlier rounds, their teams and their inspections don’t change. Inspectors get no tasks from it until you add a schedule.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="round-name">Name *</Label>
            <Input id="round-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={isLoading} />
          </div>
          <fieldset className="space-y-2" disabled={isLoading}>
            <legend className="mb-2 text-sm font-medium">Teams of this round</legend>
            {options
              .filter(([k]) => k === "none" || (canCopy && withTeams.length > 0))
              .map(([key, label, hint]) => (
                <label key={key} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${copy === key ? "border-primary bg-primary/5" : "border-slate-200"}`}>
                  <input type="radio" name="round-copy" className="mt-1 accent-primary" checked={copy === key} onChange={() => setCopy(key)} />
                  <span className="text-sm">
                    <span className="font-medium">{label}</span>
                    <span className="block text-xs text-slate-500">{hint}</span>
                  </span>
                </label>
              ))}
          </fieldset>
          {copy !== "none" && (
            <div className="space-y-1">
              <Label htmlFor="round-from">Copy from</Label>
              <select id="round-from" className={selectClass} value={from} onChange={(e) => setFrom(e.target.value)} disabled={isLoading}>
                <RoundOptions rounds={withTeams} />
              </select>
              <p className="text-xs text-slate-500">You can change the copied teams freely; the teams they came from stay as they are.</p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button onClick={save} disabled={isLoading}>
            {isLoading ? "Adding…" : "Add round"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Copy teams of another round into a round that already exists. */
export function CopyTeamsDialog({ round, rounds, onClose }: { round: InspectionRound; rounds: InspectionRound[]; onClose: () => void }) {
  const sources = rounds.filter((r) => r.round_id !== round.round_id && r.sector_node_id === round.sector_node_id && r.teams > 0);
  const [copyTeams, { isLoading }] = useCopyRoundTeamsMutation();
  const [from, setFrom] = useState(sources[0]?.round_id ?? "");
  const [licenses, setLicenses] = useState(false);

  const save = async () => {
    try {
      const r = await copyTeams({ id: round.round_id, copy_from: from, licenses }).unwrap();
      toast.success(r.message, { duration: 8000 });
      onClose();
    } catch (e) {
      toast.error(errorText(e, "Could not copy the teams."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !isLoading && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy teams into {round.name}</DialogTitle>
          <DialogDescription>Teams that already exist in {round.name}, and people already in one of its teams, are left as they are.</DialogDescription>
        </DialogHeader>
        {sources.length === 0 ? (
          <p className="text-sm text-slate-600">No other round has teams to copy.</p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="copy-from">Copy from</Label>
              <select id="copy-from" className={selectClass} value={from} onChange={(e) => setFrom(e.target.value)} disabled={isLoading}>
                <RoundOptions rounds={sources} />
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-primary" checked={licenses} onChange={(e) => setLicenses(e.target.checked)} disabled={isLoading} /> Copy their licenses too
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button onClick={save} disabled={isLoading || !from}>
            {isLoading ? "Copying…" : "Copy teams"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RenameRoundDialog({ round, onClose }: { round: InspectionRound; onClose: () => void }) {
  const [updateRound, { isLoading }] = useUpdateRoundMutation();
  const [name, setName] = useState(round.name);
  const save = async () => {
    if (name.trim().length < 2) return toast.error("Give the round a name.");
    try {
      await updateRound({ id: round.round_id, data: { name: name.trim() } }).unwrap();
      toast.success("Round renamed.");
      onClose();
    } catch (e) {
      toast.error(errorText(e, "Could not rename the round."));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !isLoading && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename {round.name}</DialogTitle>
          <DialogDescription>Inspectors see this name on their tasks.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="rename-round">Name</Label>
          <Input id="rename-round" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={isLoading} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button onClick={save} disabled={isLoading}>
            {isLoading ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Says what is still open before the round is closed. */
export function CloseRoundDialog({ round, onClose }: { round: InspectionRound; onClose: () => void }) {
  const [closeRound, { isLoading }] = useCloseRoundMutation();
  const left = round.todo + round.in_progress;
  const confirm = async () => {
    try {
      const r = await closeRound(round.round_id).unwrap();
      toast.success(r.message);
      onClose();
    } catch (e) {
      toast.error(errorText(e, "Could not close the round."));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !isLoading && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Close {round.name}?</DialogTitle>
          <DialogDescription>Teams can no longer fill in or submit its inspections. Nothing is deleted, and you can reopen it.</DialogDescription>
        </DialogHeader>
        {left > 0 ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <b>{count(left, "inspection")} not submitted yet:</b> {round.todo} not started, {round.in_progress} in progress. They stay “Not submitted”, with the answers saved so far.
          </p>
        ) : (
          round.total > 0 && <p className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">All its inspections ({round.total}) are submitted.</p>
        )}
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
          {round.active_schedules > 0 && <li>{round.active_schedules === 1 ? "Its schedule ends" : `Its ${round.active_schedules} schedules end`}, and reminders stop.</li>}
          <li>
            You can still open sections of submitted inspections for correction.
            {round.to_update > 0 ? ` Already open now: ${round.to_update}; teams can still send those updates.` : ""}
          </li>
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={isLoading}>
            {isLoading ? "Closing…" : "Close round"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
