import { getLocale, getTranslations } from "next-intl/server";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { formatBytes } from "@/lib/storage";
import { getEffectiveTierAccountCounts } from "@/lib/quota";
import NewTierForm from "@/components/admin/NewTierForm";
import TierRow from "@/components/admin/TierRow";

export const dynamic = "force-dynamic";

/**
 * Storage tiers: named allowances, defined once and assigned to accounts from
 * the storage page. The default is what every new account gets, and what an
 * expired assignment falls back to.
 */
export default async function TiersPage() {
  const locale = await getLocale();
  await requireAdmin(locale);
  const t = await getTranslations("adminTiers");

  const [tiers, accountCounts] = await Promise.all([
    prisma.tier.findMany({
      orderBy: [{ sortOrder: "asc" }, { quotaBytes: "asc" }]
    }),
    getEffectiveTierAccountCounts()
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-[-0.03em]">{t("title")}</h1>
        <p className="mt-1 text-sm text-fg-subtle">{t("intro")}</p>
      </div>

      <div className="@container overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-sm @max-4xl:block">
          <thead className="border-b border-border bg-surface text-left text-fg-muted @max-4xl:hidden">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">{t("colName")}</th>
              <th scope="col" className="px-4 py-3 font-medium">{t("colLimit")}</th>
              <th className="px-4 py-3 font-medium">{t("colAccounts")}</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="@max-4xl:block">
            {tiers.map((tier) => {
              const accountCount = accountCounts.get(tier.id) ?? 0;
              return (
                <TierRow
                  key={tier.id}
                  tier={{
                    id: tier.id,
                    name: tier.name,
                    // Two decimals so a sub-GiB tier (a trial, say) does not
                    // round to zero and become "no storage at all" on save.
                    quotaGib:
                      Math.round((Number(tier.quotaBytes) / 1024 ** 3) * 100) /
                      100,
                    quotaLabel: formatBytes(Number(tier.quotaBytes)),
                    isDefault: tier.isDefault,
                    accountCount
                  }}
                  labels={{
                    name: t("namePlaceholder"),
                    limit: t("colLimit"),
                    save: t("save"),
                    unit: t("unitGib"),
                    makeDefault: t("makeDefault"),
                    defaultBadge: t("defaultBadge"),
                    defaultHint: t("defaultHint"),
                    delete: t("delete"),
                    confirmDelete: t("confirmDelete"),
                    errorIsDefault: t("errorIsDefault"),
                    errorInUse: t("errorInUse"),
                    accounts: t("accountsCount", { count: accountCount })
                  }}
                />
              );
            })}
          </tbody>
        </table>
      </div>

      <NewTierForm
        labels={{
          title: t("newTitle"),
          name: t("namePlaceholder"),
          limit: t("colLimit"),
          unit: t("unitGib"),
          create: t("create"),
          errorValidation: t("errorValidation"),
          errorDuplicate: t("errorDuplicate")
        }}
      />
    </div>
  );
}
