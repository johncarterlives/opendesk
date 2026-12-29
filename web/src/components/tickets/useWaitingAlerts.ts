import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { alertSoundOn, playAlertOnce } from "@/lib/alertSound";
import { blinkTitle } from "@/lib/chatWaiting";
import { useWorkspace } from "@/lib/session";
import { useUrgentChats } from "./useUrgentChats";

// App-wide alerts for live chat visitors waiting with nobody on it, on every page: a
// chime when one starts waiting, a softer reminder every minute while any still waits,
// and a blinking tab title while the tab is in the background. A chat someone picked up
// (open, viewing, replying or assigned) stops alerting.

const REMINDER_MS = 60_000;

export function useWaitingAlerts(enabled: boolean) {
  const { t } = useTranslation("inbox");
  const workspace = useWorkspace();
  const scope = `${workspace?.id}:${workspace?.settings?.chat_waiting_alerts ?? "all"}`;
  const { urgent, ready } = useUrgentChats(enabled, true);
  // Checked once a minute while someone waits, never every second: this runs in the app's frame.
  const [minute, setMinute] = useState(0);
  const waiting = urgent.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setMinute((m) => m + 1), REMINDER_MS / 4);
    return () => clearInterval(id);
  }, [waiting]);
  const key = urgent
    .map((x) => x.ticket.id)
    .sort()
    .join(",");

  const seen = useRef<{ scope: string; ids: Set<string> } | null>(null);
  const lastSound = useRef(0);

  // On first load or a change of workspace or alert settings, leave existing waits
  // to the reminder. Only a new arrival should chime.
  useEffect(() => {
    if (!ready) {
      seen.current = null;
      return;
    }
    const previous = seen.current;
    const ids = key ? key.split(",") : [];
    seen.current = { scope, ids: new Set(ids) };
    if (previous?.scope !== scope) {
      lastSound.current = Date.now();
      return;
    }
    const fresh = ids.find((id) => !previous.ids.has(id));
    if (fresh) {
      playAlertOnce("waiting", fresh);
      lastSound.current = Date.now();
    }
  }, [key, ready, scope]);

  // Still waiting: a softer reminder every minute.
  useEffect(() => {
    if (!urgent.length || !alertSoundOn()) return;
    if (Date.now() - lastSound.current < REMINDER_MS) return;
    lastSound.current = Date.now();
    playAlertOnce("reminder", String(Math.floor(Date.now() / REMINDER_MS)));
  }, [minute, urgent.length]);

  // In a background tab, the title blinks with the count.
  const count = urgent.length;
  useEffect(() => count ? blinkTitle(t("waiting.title", { count })) : undefined, [count, t]);
}
