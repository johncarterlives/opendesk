import { useTranslation } from "react-i18next";
// Settings > Security > Linked sign-ins: the providers the account signs in with, and unlinking one.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Link2, Unlink } from "lucide-react";
import { ListRow, Section } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { EmptyState } from "@/components/ui/empty";
import { SkeletonRows } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { ProviderGlyph, providerName } from "@/components/auth/parts";
import { http } from "@/lib/api/client";
import type { Identity } from "@/lib/api/types";
import { cn } from "@/lib/cn";
import { shortDate } from "@/lib/format";
import { tone } from "@/lib/tones";

const key = ["me", "identities"] as const;
const me = { workspace: false } as const;

export const identityApi = {
  list: () => http.get<Identity[]>("/v1/me/identities", me),
  unlink: (id: string) => http.del(`/v1/me/identities/${id}`, undefined, me),
};

/** Apple's Hide My Email addresses forward to the person's own. */
export function isRelayAddress(email: string) {
  return email.toLowerCase().endsWith("@privaterelay.appleid.com");
}

export function IdentitiesSection() {
  const { t: a } = useTranslation("auth");
  const qc = useQueryClient();
  const confirm = useConfirm();
  const reduce = useReducedMotion();
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: key, queryFn: identityApi.list });

  const unlink = useMutation({
    mutationFn: (id: string) => identityApi.unlink(id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Identity[]>(key);
      qc.setQueryData<Identity[]>(key, (old) => old?.filter((x) => x.id !== id));
      return { prev };
    },
    onError: (e, _id, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast.error(e);
    },
    onSuccess: () => toast.success(a("signInUnlinked")),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  const list = data ?? [];
  return (
    <Section title={a("linkedSignIns")} description={a("providersYouCanSignInWith")} flush>
      {isLoading ? (
        <SkeletonRows rows={2} />
      ) : isError ? (
        <EmptyState compact lit={3} title={a("linkedSignInsCouldntLoad")} action={<Button onClick={() => void refetch()}>{a("retry")}</Button>} />
      ) : !list.length ? (
        <EmptyState
          compact
          lit={1}
          icon={
            <span className={cn("flex size-10 items-center justify-center rounded-lg", tone.blue.chip)}>
              <Link2 className="size-[18px]" />
            </span>
          }
          title={a("noLinkedSignIns")}
          description={a("signInWithAProviderToLinkIt")}
        />
      ) : (
        <AnimatePresence initial={false}>
          {list.map((x) => {
            const name = providerName(x.provider);
            return (
              <motion.div
                key={x.id}
                layout={!reduce}
                initial={reduce ? false : { opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? undefined : { opacity: 0, height: 0 }}
                transition={{ type: "spring", stiffness: 500, damping: 42 }}
              >
                <ListRow>
                  <span
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-md",
                      x.provider === "apple" ? "bg-black text-white dark:bg-white dark:text-black" : "border border-line bg-surface text-fg",
                    )}
                  >
                    <ProviderGlyph id={x.provider} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{name}</div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-fg-3">
                      {x.email && <span className="truncate">{isRelayAddress(x.email) ? a("hiddenByApple", { email: x.email }) : x.email}</span>}
                      {x.email && <span aria-hidden>·</span>}
                      <span className="shrink-0">{a("linkedOn", { date: shortDate(x.created_at) })}</span>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Unlink />}
                    aria-label={a("unlinkNamed", { name })}
                    onClick={() =>
                      confirm.show(a("unlinkBody", { name }), () => unlink.mutateAsync(x.id), {
                        title: a("unlinkTitle", { name }),
                        confirmLabel: a("unlink"),
                        danger: true,
                      })
                    }
                  >
                    {a("unlink")}
                  </Button>
                </ListRow>
              </motion.div>
            );
          })}
        </AnimatePresence>
      )}
    </Section>
  );
}
