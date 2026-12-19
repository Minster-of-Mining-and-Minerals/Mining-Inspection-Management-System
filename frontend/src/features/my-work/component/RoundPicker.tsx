"use client";

/** For an inspector with a team in more than one round: which round the page shows. */
import { useState } from "react";
import { useGetMyRoundsQuery } from "@/redux/api/myWorkApi";

/** roundId: undefined = the one the server shows by default. picker: null with a single round. */
export function useMyRound() {
  const { data: rounds = [] } = useGetMyRoundsQuery();
  const [chosen, setChosen] = useState<string>();
  // A round that is no longer theirs (left the team, hidden after closing): back to the default
  const roundId = rounds.some((r) => r.round_id === chosen) ? chosen : undefined;
  const round = rounds.find((r) => r.round_id === roundId) ?? rounds[0];
  const picker =
    rounds.length > 1 ? (
      <label className="flex w-full items-center gap-2 text-sm font-medium text-slate-700 sm:w-auto">
        <span className="shrink-0">Round</span>
        <select
          className="h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 sm:h-10 sm:flex-none"
          value={round?.round_id ?? ""}
          onChange={(e) => setChosen(e.target.value)}
        >
          {rounds.map((r) => (
            <option key={r.round_id} value={r.round_id}>
              {r.name} · {r.team.name}
              {r.state === "closed" ? " (closed)" : ""}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return { roundId, round, picker };
}
