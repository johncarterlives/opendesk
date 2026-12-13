// The details column of an open ticket, as each member arranges it (contracts/collab.md
// "Ticket details"): which sections are folded, saved with the member's sidebar so it
// follows them to every browser and device. Until a member first folds or unfolds a
// section there, what this browser remembered from before (the connected products' panels,
// Ollie) is where they start.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { SidebarPrefs } from "./api/types";
import { useSaveSidebarPrefs } from "./collab/hooks";
import { normalizePrefs } from "./collab/sidebarPrefs";
import { q, qk } from "./queries";

/** The sections of the details column that fold. A connected product's panel is "panel:<id>". */
export type DetailsSectionId = "properties" | "fields" | "ollie" | "links" | "wiki" | "side_conversations" | "sla" | "satisfaction" | "customer" | "details" | `panel:${string}`;

/** At most this many folded sections are kept (the server's limit). */
export const MAX_FOLDED = 100;

const PANELS_CLOSED = "od-ticket-panels-closed";
const OLLIE_OPEN = "od-ollie-panel";

/** The folds this browser kept before they were the member's: closed panels, and Ollie when hidden. */
export function legacyFolded(storage: Pick<Storage, "getItem"> | null = safeStorage()): string[] {
  if (!storage) return [];
  const out: string[] = [];
  try {
    const v = JSON.parse(storage.getItem(PANELS_CLOSED) ?? "[]");
    if (Array.isArray(v)) for (const id of v) if (typeof id === "string" && id) out.push(`panel:${id}`);
  } catch {
    /* unreadable: nothing folded */
  }
  try {
    if (storage.getItem(OLLIE_OPEN) === "0") out.push("ollie");
  } catch {
    /* storage unavailable */
  }
  return out;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The member's folded sections: saved ones, else what this browser kept. */
export function foldedOf(p: SidebarPrefs, legacy: () => string[] = legacyFolded): string[] {
  return p.ticket_details ? p.ticket_details.folded : legacy();
}

/** The prefs with a section folded or unfolded; the oldest folds go past MAX_FOLDED. */
export function withFold(p: SidebarPrefs, id: string, folded: boolean, legacy: () => string[] = legacyFolded): SidebarPrefs {
  const list = foldedOf(p, legacy).filter((x) => x !== id);
  if (folded) list.push(id);
  return { ...p, ticket_details: { folded: list.slice(-MAX_FOLDED) } };
}

/** Whether a section of the details column is open, and its toggle. */
export function useDetailsFold(id: DetailsSectionId): { open: boolean; toggle: () => void } {
  const qc = useQueryClient();
  const { data } = useQuery(q.mailSidebar());
  const save = useSaveSidebarPrefs();
  const open = !foldedOf(normalizePrefs(data)).includes(id);
  const toggle = useCallback(async () => {
    // Saved over the member's whole sidebar: read it first when it is not here yet.
    let current = qc.getQueryData<SidebarPrefs>(qk.mailSidebar);
    if (!current) {
      try {
        current = await qc.fetchQuery(q.mailSidebar());
      } catch {
        return;
      }
    }
    const p = normalizePrefs(current);
    save.mutate(withFold(p, id, !foldedOf(p).includes(id)));
  }, [qc, save, id]);
  return { open, toggle: () => void toggle() };
}
