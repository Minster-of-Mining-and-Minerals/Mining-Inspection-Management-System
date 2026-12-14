"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, X } from "lucide-react";
import { SectorLogo, sectorNames } from "@/components/common/SectorLogo";
import { useGetMyBrandQuery } from "@/redux/api/sectorNodeApi";

/** Shown if the user's sector can't be loaded */
const MINISTRY_NAMES = { top: "የማዕድን ሚኒስቴር", bottom: "Ministry of Mines" };

import { NAVIGATION, NavItem } from "@/navigation.config";
import { canAccessItem } from "@/lib/can-access";
import { usePermissions } from "@/hooks/usePermissions";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  useSidebar,
} from "@/components/ui/sidebar";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarUserCard } from "./nav-user";

const stripLocale = (pathname: string) => {
  const segments = pathname.split("/");
  if (segments.length > 1 && ["en", "am"].includes(segments[1])) {
    return "/" + segments.slice(2).join("/");
  }
  return pathname;
};

const isOn = (pathname: string, url: string) =>
  pathname === url || pathname.startsWith(`${url}/`);

// Top-level item: navy, light text; active = gold pill.
// Collapsed: a 40px square with only the icon, in line with the logo (the name stays for screen readers)
const itemClass =
  "h-10 px-3 text-[0.9375rem] text-slate-200 hover:bg-white/10 hover:text-white " +
  "data-[active=true]:bg-golden-bright data-[active=true]:font-semibold data-[active=true]:text-primary " +
  "group-data-[collapsible=icon]:!h-10 group-data-[collapsible=icon]:!w-10 group-data-[collapsible=icon]:!p-0 " +
  "group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:[&>span]:sr-only";

/** Collapsed sidebar: an item with sub-pages opens them in a small menu beside the bar */
function CollapsedNavMenu({ item, pathname }: { item: NavItem; pathname: string }) {
  return (
    <SidebarMenuItem>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <SidebarMenuButton tooltip={item.title} isActive={isOn(pathname, item.url)} className={`${itemClass} data-[active=true]:data-[state=open]:hover:bg-golden-bright data-[active=true]:data-[state=open]:hover:text-primary`}>
            <item.icon className="size-[18px]" />
            <span>{item.title}</span>
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" sideOffset={12} className="min-w-56 rounded-lg">
          <DropdownMenuLabel>{item.title}</DropdownMenuLabel>
          {item.children?.map((child) => {
            const on = isOn(pathname, child.url);
            return (
              <DropdownMenuItem key={child.url} asChild className={on ? "bg-golden-bright font-semibold text-primary focus:bg-golden-bright focus:text-primary" : ""}>
                <Link href={child.url} aria-current={on ? "page" : undefined}>
                  <child.icon className="mr-2 size-4 text-current" />
                  {child.title}
                </Link>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}

/** Groups consecutive nav items under their `section` heading */
const groupBySection = (items: NavItem[]) =>
  items.reduce<{ section: string; items: NavItem[] }[]>((groups, item) => {
    const section = item.section ?? "";
    const last = groups[groups.length - 1];
    if (last && last.section === section) last.items.push(item);
    else groups.push({ section, items: [item] });
    return groups;
  }, []);

export function AppSidebar() {
  const { permissions: userPermissions } = usePermissions();
  const rawPathname = usePathname();
  const pathname = stripLocale(rawPathname);
  const { isMobile, setOpenMobile, setOpen, state } = useSidebar();
  const collapsed = state === "collapsed" && !isMobile;

  // Phone: close the drawer after navigating, otherwise it stays over the new page
  useEffect(() => {
    setOpenMobile(false);
  }, [rawPathname, setOpenMobile]);

  // Tablet (768–1023px): collapse to the icon rail so the content keeps its width.
  // Re-expand when the window grows to desktop size. setOpen changes identity on
  // every toggle, so read it from a ref and subscribe once — otherwise a user
  // expanding the sidebar on a tablet would be collapsed straight back.
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;
  useEffect(() => {
    const tablet = window.matchMedia("(min-width: 768px) and (max-width: 1023px)");
    const apply = () => setOpenRef.current(!tablet.matches);
    if (tablet.matches) setOpenRef.current(false);
    tablet.addEventListener("change", apply);
    return () => tablet.removeEventListener("change", apply);
  }, []);

  // The user's own sector (fetched, so a renamed sector or new logo shows without signing in again)
  const { data: brand, isLoading: brandLoading } = useGetMyBrandQuery();
  const names = brand ? sectorNames(brand) : MINISTRY_NAMES;

  const visibleNav = NAVIGATION.filter((item) =>
    canAccessItem(item, userPermissions)
  ).map((item) => ({
    ...item,
    children: item.children?.filter((c) =>
      canAccessItem(c, userPermissions)
    ),
  }));

  return (
    <Sidebar collapsible="icon" variant="sidebar" className="border-r-0">
      {/* ---------- HEADER ---------- */}
      <SidebarHeader className="gap-0 p-0">
        <Link
          href="/dashboard"
          title={[names.top, names.bottom].filter(Boolean).join(" · ")}
          className="flex h-16 items-center gap-3 border-b border-white/10 px-4 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          <SectorLogo url={brand?.logo_url} />
          <span className="flex min-w-0 flex-col leading-tight group-data-[collapsible=icon]:hidden">
            {brandLoading ? (
              <>
                <span className="h-3.5 w-32 animate-pulse rounded bg-white/15" />
                <span className="mt-1.5 h-3 w-20 animate-pulse rounded bg-white/10" />
              </>
            ) : (
              <>
                <span lang={names.bottom ? "am" : undefined} className="truncate text-sm font-bold text-white">
                  {names.top}
                </span>
                {names.bottom && <span className="truncate text-xs text-slate-300">{names.bottom}</span>}
              </>
            )}
          </span>
          {isMobile && (
            <button
              type="button"
              aria-label="Close menu"
              onClick={(e) => {
                e.preventDefault();
                setOpenMobile(false);
              }}
              className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </Link>
      </SidebarHeader>

      {/* ---------- MENU ---------- */}
      {/* Still scrolls (wheel / touch), but without a visible scrollbar */}
      <SidebarContent className="py-2 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        {groupBySection(visibleNav).map(({ section, items }) => (
          <SidebarGroup key={section || items[0].url} className="px-3 py-1.5">
            {section && (
              <SidebarGroupLabel className="h-7 px-3 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-slate-400">
                {section}
              </SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {items.map((item) =>
                  item.children?.length && collapsed ? (
                    <CollapsedNavMenu key={item.title} item={item} pathname={pathname} />
                  ) : item.children?.length ? (
                    <Collapsible
                      key={item.title}
                      asChild
                      defaultOpen={isOn(pathname, item.url)}
                      className="group/collapsible"
                    >
                      <SidebarMenuItem>
                        <CollapsibleTrigger asChild>
                          <SidebarMenuButton
                            tooltip={item.title}
                            className={`${itemClass} group-data-[state=open]/collapsible:bg-white/10 group-data-[state=open]/collapsible:text-white`}
                          >
                            <item.icon className="size-[18px]" />
                            <span>{item.title}</span>
                            <ChevronRight className="ml-auto size-4 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
                          </SidebarMenuButton>
                        </CollapsibleTrigger>

                        <CollapsibleContent>
                          <SidebarMenuSub className="mx-0 ml-[1.3rem] mt-0.5 gap-0.5 border-l border-white/15 py-0.5 pl-3 pr-0">
                            {item.children.map((child) => (
                              <SidebarMenuSubItem key={child.url}>
                                <SidebarMenuSubButton
                                  asChild
                                  // Also highlight on sub-pages, e.g. a sector's detail page
                                  isActive={isOn(pathname, child.url)}
                                  className="h-9 px-3 text-slate-300 hover:bg-white/10 hover:text-white
                                    data-[active=true]:bg-golden-bright data-[active=true]:font-semibold data-[active=true]:text-primary
                                    [&>svg]:text-current"
                                >
                                  <Link href={child.url}>
                                    <child.icon className="size-4" />
                                    <span>{child.title}</span>
                                  </Link>
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            ))}
                          </SidebarMenuSub>
                        </CollapsibleContent>
                      </SidebarMenuItem>
                    </Collapsible>
                  ) : (
                    <SidebarMenuItem key={item.url}>
                      <SidebarMenuButton
                        asChild
                        isActive={isOn(pathname, item.url)}
                        tooltip={item.title}
                        className={itemClass}
                      >
                        <Link href={item.url}>
                          <item.icon className="size-[18px]" />
                          <span>{item.title}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      {/* ---------- PROFILE ---------- */}
      <SidebarFooter className="p-3 group-data-[collapsible=icon]:p-2">
        <SidebarUserCard />
      </SidebarFooter>
    </Sidebar>
  );
}
