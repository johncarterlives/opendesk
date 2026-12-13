// The person's inbox layout on a wide screen (contracts/api.md User.inbox_layout): the
// list beside a preview of the focused ticket, or the list alone. It is kept on the
// account (PATCH /v1/me) so it follows them to every browser. A choice shows at once
// and is put back when the server refuses it.

import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { api } from "./api/endpoints";
import type { InboxLayout } from "./api/types";
import { updateUser, useSession } from "./session";

/** Where a browser kept the layout before the account held it. */
export const BROWSER_LAYOUT_KEY = "od-inbox-layout";

/**
 * The layout this browser kept before the account held it, taken once: a "list" moves to an
 * account still on the default, and the browser's copy is cleared either way.
 */
export function takeBrowserLayout(storage: Pick<Storage, "getItem" | "removeItem">, account: InboxLayout): InboxLayout | null {
  try {
    const kept = storage.getItem(BROWSER_LAYOUT_KEY);
    if (kept === null) return null;
    storage.removeItem(BROWSER_LAYOUT_KEY);
    return kept === "list" && account === "split" ? "list" : null;
  } catch {
    return null;
  }
}

/** The signed-in person's inbox layout and a setter that saves it to their account. */
export function useInboxLayout(): [InboxLayout, (l: InboxLayout, onSaved?: () => void) => void] {
  const userId = useSession((s) => s.user?.id);
  const layout = useSession((s) => s.user?.inbox_layout) ?? "split";
  const save = useMutation({
    mutationFn: (inbox_layout: InboxLayout) => api.me.update({ inbox_layout }),
    onMutate: (inbox_layout) => {
      const user = useSession.getState().user;
      if (!user) return undefined;
      updateUser({ ...user, inbox_layout });
      return { id: user.id, before: user.inbox_layout };
    },
    onError: (e, _l, ctx) => {
      const user = useSession.getState().user;
      if (ctx && user?.id === ctx.id) updateUser({ ...user, inbox_layout: ctx.before });
      toast.error(e);
    },
    onSuccess: (saved) => {
      const user = useSession.getState().user;
      if (user?.id === saved.id) updateUser({ ...user, inbox_layout: saved.inbox_layout });
    },
  });
  const { mutate } = save;
  useEffect(() => {
    if (!userId) return;
    let storage: Storage;
    try {
      storage = localStorage;
    } catch {
      return;
    }
    const carried = takeBrowserLayout(storage, useSession.getState().user?.inbox_layout ?? "split");
    if (carried) mutate(carried);
  }, [userId, mutate]);
  const set = (l: InboxLayout, onSaved?: () => void) => {
    if (l !== layout) mutate(l, { onSuccess: onSaved });
  };
  return [layout, set];
}
