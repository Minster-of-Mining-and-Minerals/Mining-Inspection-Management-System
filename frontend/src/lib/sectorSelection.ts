"use client";

/**
 * The sector a central user is looking at (the Sector filter on each page:
 * components/common/SectorFilter.tsx).
 *
 * null = all sectors. It is sent to the API as the `X-Sector-Id` header (see redux/baseApi.ts);
 * the backend ignores it for sector users, who always see only their own sector.
 * Remembered in this browser only; logout clears it.
 */
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "mims.selectedSectorId";
const listeners = new Set<() => void>();

const read = (): string | null => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY) || null;
  } catch {
    return null;
  }
};

let current: string | null = read();

export const getSelectedSectorId = (): string | null => current;

export const setSelectedSectorId = (id: string | null) => {
  if (id === current) return;
  current = id;
  try {
    if (id) window.localStorage.setItem(STORAGE_KEY, id);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage blocked: keep it for this page only */
  }
  listeners.forEach((fn) => fn());
};

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** The selected sector id (null = all sectors), re-rendering when it changes. */
export const useSelectedSectorId = () => useSyncExternalStore(subscribe, getSelectedSectorId, () => null);

/*
 * The central admin's dashboard starts on the Ministry of Mines instead of all sectors.
 * Done once per sign-in (logout clears localStorage, so the next sign-in starts there again);
 * after that the admin's own choice stands, including "All sectors".
 */
/** Fixed ID of the Ministry of Mines sector (backend utils/sectorConstants.js MOM_SECTOR_ID). */
export const MINISTRY_OF_MINES_SECTOR_ID = "2c5ede6b-142b-4db7-847a-77d34a89c0ef";
const STARTED_KEY = "mims.sectorStarted";

const startDone = (): boolean => {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(STARTED_KEY) === "1";
  } catch {
    return true; // storage blocked: keep whatever is chosen
  }
};

/**
 * Sets the starting sector (only if still on "All sectors") and marks it done for this sign-in.
 * Returns true if the sector changed, so cached lists of the old choice can be dropped.
 */
export const applyStartingSector = (id: string = MINISTRY_OF_MINES_SECTOR_ID): boolean => {
  if (startDone()) return false;
  try {
    window.localStorage.setItem(STARTED_KEY, "1");
  } catch {
    /* ignore */
  }
  const change = current === null;
  if (change) setSelectedSectorId(id);
  else listeners.forEach((fn) => fn());
  return change;
};

/** True until the starting sector has been applied in this sign-in. */
export const useStartingSectorPending = () => useSyncExternalStore(subscribe, () => !startDone(), () => true);
