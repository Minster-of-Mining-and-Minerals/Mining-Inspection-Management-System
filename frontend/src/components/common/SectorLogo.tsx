"use client";

import { useRef, useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { resolveApiBaseUrl } from "@/utils/apiUrl";
import { useRemoveSectorLogoMutation, useUploadSectorLogoMutation } from "@/redux/api/sectorNodeApi";

/** Used when a sector has no logo (or it can't be loaded). */
export const MINISTRY_LOGO = "/logo-only.png";

const errorMessage = (err: unknown) => (err as { data?: { message?: string } } | undefined)?.data?.message;

const MAX_BYTES = 1024 * 1024;
const ACCEPT = ["image/png", "image/jpeg", "image/webp"];

/** Region names carry their code, e.g. "OROMIA (ET-OR)": the menu header shows the name only. */
const REGION_CODE = /\s*\([A-Z]{2}-[A-Z]{2,3}\)\s*$/;
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_m, sep: string, c: string) => sep + c.toUpperCase());

/** Amharic name (bold line) and English name (small line) of a sector. */
export function sectorNames(sector: { name: string; name_am?: string | null }) {
  const isRegion = REGION_CODE.test(sector.name);
  const en = isRegion ? titleCase(sector.name.replace(REGION_CODE, "")) : sector.name;
  const am = sector.name_am?.replace(REGION_CODE, "").trim() || "";
  return am ? { top: am, bottom: en } : { top: en, bottom: "" };
}

/** The logo inside a round white badge; falls back to the ministry logo. */
export function SectorLogo({ url, size = 40, className }: { url?: string | null; size?: number; className?: string }) {
  const src = url ? `${resolveApiBaseUrl()}${url}` : MINISTRY_LOGO;
  const [failed, setFailed] = useState<string | null>(null);
  const inner = Math.round(size * 0.75);
  return (
    <span
      className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-white", className)}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- served by the API, size is tiny */}
      <img
        src={failed === src ? MINISTRY_LOGO : src}
        alt=""
        width={inner}
        height={inner}
        onError={() => setFailed(src)}
        className="object-contain"
        style={{ width: inner, height: inner }}
      />
    </span>
  );
}

/**
 * Preview + "Upload new logo" + "Remove". Changes are saved straight away.
 * Used on the Profile page (sector admin, own sector) and in the Sectors edit dialog (central admin).
 */
export function SectorLogoField({
  sectorId,
  logoUrl,
  size = 96,
  compact = false,
}: {
  sectorId: string;
  logoUrl: string | null | undefined;
  size?: number;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  // What was just uploaded/removed here, until the parent passes the new value
  const [local, setLocal] = useState<{ base: string | null; url: string | null } | null>(null);
  const base = logoUrl ?? null;
  const current = local && local.base === base ? local.url : base;
  const setCurrent = (url: string | null) => setLocal({ base, url });

  const [upload, { isLoading: uploading }] = useUploadSectorLogoMutation();
  const [remove, { isLoading: removing }] = useRemoveSectorLogoMutation();
  const busy = uploading || removing;

  const pick = async (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    if (!ACCEPT.includes(file.type)) return toast.error("Use a PNG, JPG or WebP image.");
    if (file.size > MAX_BYTES) return toast.error("The logo can be at most 1 MB.");
    try {
      const res = await upload({ id: sectorId, file }).unwrap();
      setCurrent(res.logo_url);
      toast.success("Logo updated.");
    } catch (err) {
      toast.error(errorMessage(err) || "Could not save the logo.");
    }
  };

  const clear = async () => {
    try {
      await remove(sectorId).unwrap();
      setCurrent(null);
      toast.success("Logo removed. The ministry logo is shown again.");
    } catch (err) {
      toast.error(errorMessage(err) || "Could not remove the logo.");
    }
  };

  return (
    <div className={cn("flex items-center", compact ? "gap-3" : "flex-col gap-4 sm:flex-row sm:gap-6")}>
      <SectorLogo url={current} size={size} className="border border-slate-200" />
      <div className={cn("flex flex-col gap-2", compact && "min-w-0 flex-1")}>
        <div className="flex flex-wrap gap-2">
          <input
            ref={input}
            type="file"
            accept={ACCEPT.join(",")}
            className="hidden"
            onChange={(e) => pick(e.target.files?.[0])}
          />
          <Button
            type="button"
            size={compact ? "sm" : "default"}
            variant={compact ? "outline" : "default"}
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
            {compact ? (current ? "Change" : "Upload") : "Upload new logo"}
          </Button>
          {current && (
            <Button
              type="button"
              size={compact ? "sm" : "default"}
              variant="outline"
              disabled={busy}
              onClick={clear}
              className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
            >
              {removing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Remove
            </Button>
          )}
        </div>
        <p className="text-xs leading-relaxed text-slate-500">
          PNG, JPG or WebP, up to 1 MB. A square image looks best.
          {!compact && current && <> Remove goes back to the ministry logo.</>}
        </p>
      </div>
    </div>
  );
}
