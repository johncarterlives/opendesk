// Every emoji Unicode lists, in its groups and order, with Unicode's English name and
// keywords (CLDR) as search words. The data (emojibase-data) is a chunk of its own, fetched
// the first time a picker opens. Skin tones and the bare components (hair, tones, lone
// regional letters) are left out: a picked emoji is the default one. So are the newest emoji
// on a device that can't draw them yet.

export const UNICODE_GROUPS = ["smileys", "people", "nature", "food", "travel", "activities", "objects", "symbols", "flags"] as const;
export type UnicodeGroup = { id: (typeof UNICODE_GROUPS)[number]; emoji: [emoji: string, words: string, name: string][] };

/** One entry of emojibase-data's compact set, as far as the picker reads it. */
export type EmojibaseEntry = { unicode: string; label: string; tags?: string[]; group?: number; order?: number };

// emojibase's group numbers; 2 is the components.
const BY_NUMBER: (UnicodeGroup["id"] | null)[] = ["smileys", "people", null, "nature", "food", "travel", "activities", "objects", "symbols", "flags"];

export function unicodeGroups(data: EmojibaseEntry[]): UnicodeGroup[] {
  const groups = UNICODE_GROUPS.map((id): UnicodeGroup => ({ id, emoji: [] }));
  const sorted = [...data].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  for (const e of sorted) {
    const id = e.group === undefined ? null : BY_NUMBER[e.group];
    if (!id) continue;
    const words = new Set(`${e.label} ${(e.tags ?? []).join(" ")}`.toLowerCase().split(/[\s:,.()“”"!]+/).filter(Boolean));
    groups[UNICODE_GROUPS.indexOf(id)].emoji.push([e.unicode, [...words].join(" "), e.label]);
  }
  return groups;
}

/** The single emoji of Unicode 16 to 18: a device whose fonts are older draws a box for them. */
export const RECENT = "🫩 🫆 🪾 🫜 🪉 🪏 🫟 🫪 🫯 🫈 🫍 🛘 🪊 🪎 🫫 🫹 🫺 🫌 🫝 🛙 🪋 🪌 🪍".split(" ");

/**
 * The recent emoji this device has no picture for. An emoji keeps its colours whatever ink it
 * is drawn with, and the box in place of a missing one takes the ink's.
 */
export function undrawn(recent: readonly string[] = RECENT): Set<string> {
  const size = 20;
  const ctx = Object.assign(document.createElement("canvas"), { width: size, height: size }).getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Set();
  ctx.font = `${size - 4}px sans-serif`;
  ctx.textBaseline = "top";
  const draw = (e: string, ink: string) => {
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = ink;
    ctx.fillText(e, 0, 0);
    return ctx.getImageData(0, 0, size, size).data.join();
  };
  return new Set(recent.filter((e) => draw(e, "#f00") !== draw(e, "#00f")));
}

let loaded: UnicodeGroup[] | null = null;
let loading: Promise<UnicodeGroup[]> | null = null;

/** Unicode's emoji once they are here, else null. */
export const loadedEmoji = () => loaded;

/** Fetches Unicode's emoji, once; a failure is tried again on the next call. */
export function loadEmoji(): Promise<UnicodeGroup[]> {
  loading ??= import("emojibase-data/en/compact.json").then(
    (m) => {
      const missing = undrawn();
      return (loaded = unicodeGroups((m.default as EmojibaseEntry[]).filter((e) => !missing.has(e.unicode))));
    },
    (err: unknown) => {
      loading = null;
      throw err;
    },
  );
  return loading;
}
