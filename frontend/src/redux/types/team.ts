import type { CompanyLicense } from "./company";
import type { RoundRef } from "./round";

export type TeamRole = "leader" | "member";

export interface TeamUser {
  user_id: string;
  full_name: string;
  email: string;
  phone_number: string | null;
  is_active: boolean;
}

/** A user's membership of a team (a person is in at most one team per round). */
export interface TeamMember {
  team_member_id: string;
  team_id: string;
  user_id: string;
  role: TeamRole;
  joined_on: string;
  left_on: string | null;
  user: TeamUser;
}

export interface Team {
  team_id: string;
  round_id: string;
  /** The inspection round the team belongs to */
  round?: RoundRef | null;
  name: string;
  code: string | null;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  license_count?: number;
  members: TeamMember[];
  /** The sector the team belongs to */
  sector_node_id?: string;
  sector?: { sector_node_id: string; name: string; name_am?: string | null } | null;
}

/** A license's latest inspection given to the team */
export interface TeamLicenseInspection {
  inspection_id: string;
  status: "todo" | "in_progress" | "submitted";
  occurrence_date: string;
  due_at: string;
  submitted_at: string | null;
  is_late: boolean;
}

export interface TeamDetail extends Team {
  licenses: (CompanyLicense & { latest_inspection?: TeamLicenseInspection | null })[];
}

export interface TeamRef {
  team_id: string;
  name: string;
  code: string | null;
  is_active?: boolean;
}

/** Someone who can be put in a team, with the team they are in now in the same round (if any). */
export interface AssignableUser extends TeamUser {
  current_team: TeamRef | null;
}

export interface TeamPayload {
  name?: string;
  code?: string | null;
  description?: string | null;
  is_active?: boolean;
}

export const memberName = (m: TeamMember) => m.user?.full_name || "—";
