/** Inspection rounds of a sector. Mirrors backend services/roundService.js. */

/** current: the newest round with inspections; previous: an older one; not_started: no inspections yet */
export type RoundState = "current" | "previous" | "closed" | "not_started";

/** A round as other records carry it (teams, schedules, inspections) */
export interface RoundRef {
  round_id: string;
  name: string;
  number: number;
  status: "open" | "closed";
  state?: RoundState;
}

export interface InspectionRound extends RoundRef {
  state: RoundState;
  sector_node_id: string;
  sector_name: string;
  sector_name_am: string | null;
  is_current: boolean;
  is_previous: boolean;
  /** Previous rounds: inspectors still see their finished inspections */
  show_finished: boolean;
  hides_finished: boolean;
  closed_at: string | null;
  closed_by_name: string | null;
  created_at: string;
  teams: number;
  people: number;
  licenses: number;
  schedules: number;
  active_schedules: number;
  total: number;
  todo: number;
  in_progress: number;
  submitted: number;
  overdue: number;
  /** Submitted inspections with sections open for update */
  to_update: number;
}

/** A round the signed-in inspector has a team in */
export interface MyRound {
  round_id: string;
  name: string;
  number: number;
  state: RoundState;
  hides_finished: boolean;
  team: { team_id: string; name: string; code: string | null };
  role: "leader" | "member";
}

export type RoundCopy = "none" | "members" | "members_licenses";

export const ROUND_STATE_LABEL: Record<RoundState, string> = {
  current: "Current",
  previous: "Previous",
  closed: "Closed",
  not_started: "Not started",
};
