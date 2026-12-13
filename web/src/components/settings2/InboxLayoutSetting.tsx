// The person's inbox layout on a wide screen: the list beside a preview of the focused
// ticket, or the list alone. Saved to the account (lib/inboxLayout.ts) as soon as it
// changes, so it follows them to every browser; the inbox toolbar sets the same choice.

import { useTranslation } from "react-i18next";
import { Row } from "@/components/layout";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { InboxLayout } from "@/lib/api/types";
import { useInboxLayout } from "@/lib/inboxLayout";

export function InboxLayoutSetting() {
  const { t } = useTranslation("settings");
  const [layout, setLayout] = useInboxLayout();
  return (
    <Row label={t("profile.inbox.label")} description={t("profile.inbox.labelHint")} htmlFor="inbox-layout">
      <Select<InboxLayout>
        id="inbox-layout"
        aria-label={t("profile.inbox.label")}
        value={layout}
        onChange={(v) => setLayout(v, () => toast.success(t("profile.inbox.saved")))}
        className="w-48"
        options={[
          { value: "split", label: t("profile.inbox.split") },
          { value: "list", label: t("profile.inbox.list") },
        ]}
      />
    </Row>
  );
}
