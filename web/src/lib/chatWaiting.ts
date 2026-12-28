import type { ChatWaitingAlerts } from "./api/types";

/** Both unassigned chats and chat assignments follow the ticket's workspace. */
export function chatAlertsEnabled(mode: ChatWaitingAlerts | undefined, handedOff: boolean): boolean {
  return mode !== "off" && !(mode === "except_handoffs" && handedOff);
}

// Waiting counts and assignment pop-ups share one clock so neither can save the
// other's alert as the page title. A title the page sets meanwhile takes precedence.
const titles = new Set<{ text: string }>();
let timer: ReturnType<typeof setInterval> | undefined;
let saved = "";
let shown: string | null = null;

function restoreTitle() {
  if (document.title === shown) document.title = saved;
  shown = null;
}

function tick() {
  if (!document.hidden || document.title === shown) return restoreTitle();
  saved = document.title;
  shown = [...titles].at(-1)!.text;
  document.title = shown;
}

/** Blink the latest chat alert while the tab is in the background. */
export function blinkTitle(text: string): () => void {
  if (typeof document === "undefined") return () => undefined;
  const entry = { text };
  titles.add(entry);
  timer ??= setInterval(tick, 1000);
  return () => {
    titles.delete(entry);
    if (shown === text) restoreTitle();
    if (!titles.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
