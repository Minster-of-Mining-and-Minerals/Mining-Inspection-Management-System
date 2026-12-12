import React, { useCallback } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ActionButton, PageLayoutProps } from "@/types/tableLayout";
import { FilterPopover } from "./FilterDrawer";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Select,
  SelectItem,
  SelectContent,
  SelectValue,
  SelectTrigger,
} from "@/components/ui/select";
import { usePermissions } from "@/hooks/usePermissions";
import { SectorSelect } from "@/components/common/SectorFilter";
import type { FilterField } from "@/types/tableLayout";

/** One filter shown in the row next to the search (sector list, or a row of buttons). */
function InlineFilter({ field }: { field: FilterField }) {
  const label = <span className="hidden text-[11px] font-bold uppercase tracking-wide text-slate-500 sm:inline">{field.label}</span>;
  if (field.type === "sector") {
    return (
      <div className="flex basis-full items-center gap-2 sm:basis-auto">
        {label}
        <SectorSelect className="w-full" />
      </div>
    );
  }
  if (field.type === "segmented") {
    const current = field.value ?? field.defaultValue ?? "";
    return (
      <div className="flex basis-full items-center gap-2 sm:basis-auto">
        {label}
        <div role="group" aria-label={field.label} className="flex w-full overflow-hidden rounded-md border border-input bg-white sm:w-auto">
          {field.options?.map((o) => {
            const on = o.value === current;
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                onClick={() => field.onChange(o.value)}
                className={`flex h-12 flex-1 items-center justify-center gap-1.5 border-r border-slate-200 px-3 text-sm last:border-r-0 sm:h-9 sm:flex-none ${
                  on ? "bg-primary font-semibold text-white" : "text-slate-700 hover:bg-slate-50"
                }`}
              >
                {o.label}
                {o.count !== undefined && (
                  <span className={`rounded-full px-1.5 text-[11px] font-bold ${on ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"}`}>{o.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  return null;
}

export const TableLayout: React.FC<PageLayoutProps> = ({
  title,
  description,
  actions = [],
  filters = [],
  sideActions = [],
  children,
  filterColumnsPerRow = 1,
  summary,
  showClearFilters = true,
  showToggleHierarchyNode,
  toggleHierarchyNode,
  setToggleHierarchyNode,
}) => {
  const { canAny } = usePermissions();
  // Get URL state for search
  const searchParams = useSearchParams();
  const router = useRouter();

  const searchQuery = searchParams.get("search") || "";

  const [localSearch, setLocalSearch] = React.useState(searchQuery);

  React.useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (localSearch !== searchQuery) {
        const params = new URLSearchParams(searchParams.toString());
        params.set("search", localSearch);
        params.set("page", "1");
        router.push(`${window.location.pathname}?${params.toString()}`);
      }
    }, 500);

    return () => clearTimeout(timer);
  }, [localSearch, searchQuery, searchParams, router]);

  const handleSearchChange = (value: string) => {
    setLocalSearch(value);
  };

  // Sector and status sit in the row, always visible; the rest stay under "Filters"
  const inlineFilters = filters.filter((f) => f.inline);
  const popoverFilters = filters.filter((f) => !f.inline);
  const changed = (f: FilterField) => f.defaultValue !== undefined && (f.value ?? f.defaultValue) !== f.defaultValue;
  const anyInlineOn = inlineFilters.some(changed);
  const clearInline = () => inlineFilters.filter(changed).forEach((f) => f.onChange(f.defaultValue));

  const filteredActions = actions.filter((action) => {
    if (!action.permissions || action.permissions.length === 0) {
      return true; // no permission required
    }
    return canAny(action.permissions as any);
  });

  return (
    <div className="w-full rounded-lg border bg-white p-3 shadow sm:p-6">
      <div className="w-full space-y-4 sm:space-y-6">
        {/* Page Header - Single Line Layout */}
        <div className="flex flex-col w-full bg lg:flex-row lg:items-center lg:justify-between gap-4">
          {/* Left side - Title and Description */}
          {title && description && (
            <div>
              {title && (
                <h1 className="text-xl font-semibold text-primary/90">
                  {title}
                </h1>
              )}
              {description && (
                <p className="text-gray-500 text-base">{description}</p>
              )}
            </div>
          )}
          <div className="flex w-fit">
            {sideActions && sideActions.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                {sideActions.map((action: ActionButton, index: number) => (
                  <Button
                    key={index}
                    variant={action.variant || "default"}
                    size={action.size || "default"}
                    onClick={action.onClick}
                    disabled={action.disabled || action.loading}
                    className="flex items-center space-x-2"
                  >
                    {action.icon && (
                      <span className="h-4 w-4">{action.icon}</span>
                    )}
                    <span>{action.label}</span>
                  </Button>
                ))}
              </div>
            )}
          </div>
          {/* Right side - Search, Filters, and Actions in one line */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {/* Search */}
            <div className="relative min-w-0 basis-full sm:basis-auto">
              <Search className="absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 transform text-gray-400" />
              <Input
                placeholder="Search..."
                aria-label="Search"
                value={localSearch}
                onChange={(e) => handleSearchChange(e.target.value)}
                className="h-12 w-full pl-10 text-[15px] sm:h-9 sm:w-64 sm:text-sm"
              />
            </div>
            {showToggleHierarchyNode && (
              <Select
                value={toggleHierarchyNode ? "hierarchy" : "list"}
                onValueChange={(value: string) =>
                  setToggleHierarchyNode?.(value === "hierarchy" ? true : false)
                }
              >
                <SelectTrigger className="w-40 bg-white text-gray-700 border-gray-300 focus:ring-0">
                  <SelectValue placeholder="Hierarchy View" />
                </SelectTrigger>
                <SelectContent className="bg-white">
                  <SelectItem
                    value="list"
                    className="text-gray-700 hover:bg-gray-200"
                  >
                    List View
                  </SelectItem>
                  <SelectItem
                    value="hierarchy"
                    className="text-gray-700 hover:bg-gray-200"
                  >
                    Hierarchy View
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
            {/* Sector and status: always visible */}
            {inlineFilters.map((f) => (
              <InlineFilter key={f.key} field={f} />
            ))}
            {showClearFilters && anyInlineOn && (
              <button
                type="button"
                onClick={clearInline}
                className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                <X className="h-3.5 w-3.5" /> Clear filters
              </button>
            )}
            {/* Other filters */}
            {popoverFilters.length > 0 && (
              <FilterPopover
                filters={popoverFilters}
                columnsPerRow={filterColumnsPerRow}
              />
            )}

            {filteredActions.length > 0 && (
              <div className="flex flex-1 items-center gap-2 sm:flex-none">
                {filteredActions.map((action, index) => (
                  <Button
                    key={index}
                    variant={action.variant || "default"}
                    size={action.size || "default"}
                    onClick={action.onClick}
                    disabled={action.disabled || action.loading}
                    className="flex h-12 flex-1 items-center justify-center space-x-2 sm:h-9 sm:flex-none"
                  >
                    {action.loading ? (
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    ) : (
                      action.icon && (
                        <span className="h-4 w-4">{action.icon}</span>
                      )
                    )}
                    <span>{action.label}</span>
                  </Button>
                ))}
              </div>
            )}
          </div>
        </div>

        {summary && <p className="-mt-2 text-xs text-slate-600 sm:-mt-3">{summary}</p>}

        {/* Main Content */}
        <div className="bg-white">{children}</div>
      </div>
    </div>
  );
};
