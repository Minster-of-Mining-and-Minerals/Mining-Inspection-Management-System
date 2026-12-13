import type { ReactNode } from "react";

export interface BreadcrumbItem {
  label: string;
  href?: string;
  icon?: ReactNode;
}

export interface ActionButton {
  label: string;
  icon?: ReactNode;
  variant?: "default" | "secondary" | "outline" | "destructive" | "ghost";
  size?: "default" | "sm" | "lg";
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  permissions?: string[];
}

export interface FilterField {
  key: string;
  label: string;
  /** sector: the grouped sector list; segmented: a row of buttons (e.g. All / Active / Inactive) */
  type: "text" | "select" | "multiselect" | "date" | "daterange" | "sector" | "segmented";
  placeholder?: string;
  /** count: shown on a segmented button or an inline select's choice */
  options?: Array<{ label: string; value: string; count?: number }>;
  value?: any;
  onChange: (value: any) => void;
  /** Shown in the filter row next to the search, not inside the "Filters" button */
  inline?: boolean;
  /** Inline sector or select: the label sits inside the box ("Role  Supervisor") */
  labelInside?: boolean;
  /** The "no filter" value; "Clear filters" sets it back */
  defaultValue?: any;
}

export interface PageLayoutProps {
  title?: string;
  description?: string;
  actions?: ActionButton[];
  filters?: FilterField[];
  sideActions?: ActionButton[];
  children?: ReactNode;
  filterColumnsPerRow?: number;
  /** A line under the filters, e.g. "Showing 4 active users in GIE" */
  summary?: ReactNode;
  /** Show "Clear filters" when a sector or status filter is on (default true) */
  showClearFilters?: boolean;
  /** Inline filters on a row of their own, under the search and the buttons (default false) */
  filtersOnOwnRow?: boolean;
  showToggleHierarchyNode?: boolean;
  toggleHierarchyNode?: boolean;
  setToggleHierarchyNode?;
}

export interface DetailPageLayoutProps {
  title: string;
  description?: string;
  backTo: string;
  actions?: ActionButton[];
  children: ReactNode;
}
