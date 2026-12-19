import type { RoundRef } from "./round";
import type { LicenseBoundary } from "@/utils/licenseArea";
import type { AreaRef } from "./adminArea";

export type LicenseType = "exploration" | "mining";
export type LicenseStatus = "active" | "suspended" | "expired" | "revoked";
/** Editable grouping of minerals (Base Data → Mineral Categories). */
export interface MineralCategory {
  category_id: string;
  /** Stable key; "other" is the fallback category and cannot be removed */
  code?: string;
  name: string;
  name_am: string | null;
  sort_order?: number;
  is_active?: boolean;
  mineral_count?: number;
}

export interface Mineral {
  mineral_id: string;
  name: string;
  name_am: string | null;
  category_id: string;
  category?: MineralCategory | null;
  aliases?: string[];
  is_active?: boolean;
  license_count?: number;
}

export interface MineralPayload {
  name?: string;
  name_am?: string | null;
  category_id?: string;
  aliases?: string[];
  is_active?: boolean;
}

export interface MineralCategoryPayload {
  name?: string;
  name_am?: string | null;
  sort_order?: number;
  is_active?: boolean;
}

/** A license area with its parent (zone) and grandparent (region). */
export interface LicenseAreaRef extends AreaRef {
  center_lat?: number | null;
  center_lng?: number | null;
  parent?: (AreaRef & { parent?: AreaRef | null }) | null;
}

export interface CompanyLicense {
  license_id: string;
  company_id: string;
  license_number: string;
  license_type: LicenseType;
  mineral_text?: string | null;
  issued_on: string | null;
  expires_on?: string | null;
  date_note?: string | null;
  site_name?: string | null;
  status: LicenseStatus;
  notes?: string | null;
  minerals: Mineral[];
  areas: LicenseAreaRef[];
  /** Team(s) responsible for inspecting this license */
  teams?: { team_id: string; name: string; code: string | null; is_active: boolean; round?: RoundRef | null }[];
  company?: { company_id: string; name: string; name_am: string | null; is_active: boolean };
  /** On the company page: the license's latest inspections and how many there are */
  inspections?: {
    total: number;
    submitted: number;
    recent: {
      inspection_id: string;
      status: "todo" | "in_progress" | "submitted";
      occurrence_date: string;
      due_at: string;
      submitted_at: string | null;
      is_late: boolean;
      form_name: string | null;
      round_name?: string | null;
      /** Its round is closed: not submitted ones stay so */
      round_closed?: boolean;
      team: { team_id: string; name: string } | null;
    }[];
  };
}

export interface Company {
  company_id: string;
  name: string;
  name_am: string | null;
  tin: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  contact_person: string | null;
  contact_phone: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  license_count?: number;
  licenses: CompanyLicense[];
}

export interface CompanyStats {
  companies: number;
  licenses: number;
  exploration: number;
  mining: number;
  active_licenses: number;
}

export interface CompanyListParams {
  search?: string;
  area_id?: string;
  mineral_id?: string;
  license_type?: LicenseType;
  license_status?: LicenseStatus;
  is_active?: boolean;
  page?: number;
  limit?: number;
}

/** Filters of the license map (the company list's filters plus team, RED ZONE and overdue). */
export interface LicenseMapParams extends Omit<CompanyListParams, "page" | "limit"> {
  /** a team, or "none": licenses with no team */
  team_id?: string;
  /** only this round's teams and tasks */
  round_id?: string;
  /** the current task is the latest of this schedule (default: the license's latest task) */
  schedule_id?: string;
  red_zone?: boolean;
  overdue?: boolean;
}

/** A license on the companies map (GET /api/licenses/map). */
export interface MapLicenseRow {
  license_id: string;
  license_number: string;
  license_type: LicenseType;
  status: LicenseStatus;
  /** GeoJSON MultiPolygon in WGS 84; null when the license has no surveyed area */
  boundary: LicenseBoundary | null;
  center_lat: number | null;
  center_lng: number | null;
  notes: string | null;
  travel_mode: "car" | "plane" | null;
  airport: string | null;
  mineral_text: string | null;
  minerals: string | null;
  company_id: string;
  company_name: string;
  sector_name: string;
  team_id: string | null;
  team_name: string | null;
  /** Name of the round the team belongs to */
  team_round: string | null;
  region: string | null;
  woreda: string | null;
  last_score: number | null;
  last_inspected_at: string | null;
  open_tasks: number;
  overdue_tasks: number;
  /** The current task (latest, or the latest of the chosen schedule) */
  task_id: string | null;
  task_status: "todo" | "in_progress" | "submitted" | null;
  task_due_at: string | null;
  /** The day the task was given */
  task_round: string | null;
  /** Its inspection round is closed */
  task_closed: boolean;
  task_submitted_at: string | null;
}

export interface CompanyPayload {
  name?: string;
  name_am?: string | null;
  tin?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  contact_person?: string | null;
  contact_phone?: string | null;
  notes?: string | null;
  is_active?: boolean;
}

export interface LicensePayload {
  license_number?: string;
  license_type?: LicenseType;
  status?: LicenseStatus;
  mineral_ids?: string[];
  area_ids?: string[];
  mineral_text?: string | null;
  issued_on?: string | null;
  expires_on?: string | null;
  date_note?: string | null;
  site_name?: string | null;
  notes?: string | null;
}

export const LICENSE_TYPE_LABEL: Record<LicenseType, string> = {
  exploration: "Exploration",
  mining: "Mining",
};

export const LICENSE_STATUS_LABEL: Record<LicenseStatus, string> = {
  active: "Active",
  suspended: "Suspended",
  expired: "Expired",
  revoked: "Revoked",
};

/** "Sherkole, Assosa, Benishangul-Gumuz" for a woreda; shorter for a zone or region. */
export const areaPath = (a: LicenseAreaRef) =>
  [a.name, a.parent?.name, a.parent?.parent?.name].filter(Boolean).join(", ");

/** Distinct region names a set of licenses is in. */
export const regionsOf = (licenses: CompanyLicense[]) => {
  const names = new Set<string>();
  for (const l of licenses)
    for (const a of l.areas) {
      const region = a.level === "region" ? a.name : a.level === "zone" ? a.parent?.name : a.parent?.parent?.name;
      if (region) names.add(region);
    }
  return [...names].sort();
};

/** A license's surveyed area: GeoJSON in WGS 84, its centre, and the woredas it lies in */
export interface LicenseArea {
  license_id: string;
  license_number: string;
  boundary: LicenseBoundary | null;
  center_lat: number | null;
  center_lng: number | null;
  location_source: "coordinates" | "list" | null;
  areas: { area_id: string; name: string; level: string }[];
}
