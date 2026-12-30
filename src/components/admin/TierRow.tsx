"use client";

import { useActionState } from "react";
import {
  deleteTier,
  setDefaultTier,
  updateTier,
  type DeleteTierState
} from "@/app/[locale]/admin/(protected)/tiers/actions";
import { ConfirmForm } from "@/components/ui/ConfirmDialog";

/**
 * One tier: rename, re-limit, promote to default, delete.
 *
 * Separate forms rather than one, because they are unrelated actions that
 * happen to share a row — and nesting forms is invalid HTML anyway. Same shape
 * as QuotaControls next door.
 */
export default function TierRow({
  tier,
  labels
}: {
  tier: {
    id: string;
    name: string;
    quotaGib: number;
    quotaLabel: string;
    isDefault: boolean;
    accountCount: number;
  };
  labels: {
    name: string;
    limit: string;
    save: string;
    unit: string;
    makeDefault: string;
    defaultBadge: string;
    defaultHint: string;
    delete: string;
    confirmDelete: string;
    errorIsDefault: string;
    errorInUse: string;
    accounts: string;
  };
}) {
  const [deleteState, deleteAction] = useActionState<DeleteTierState, FormData>(
    deleteTier,
    {}
  );

  const error =
    deleteState.error === "isDefault"
      ? labels.errorIsDefault
      : deleteState.error === "inUse"
        ? labels.errorInUse
        : null;

  return (
    <tr className="border-b border-border last:border-0 @max-4xl:grid @max-4xl:grid-cols-1 @max-4xl:gap-3 @max-4xl:p-4">
      <td className="px-4 py-3 @max-4xl:p-0">
        <label className="mb-1 block text-xs font-semibold text-fg-muted @4xl:sr-only" htmlFor={`tier-name-${tier.id}`}>
          {labels.name}
        </label>
        <form
          action={updateTier}
          id={`tier-${tier.id}`}
          className="flex items-center gap-2"
        >
          <input type="hidden" name="id" value={tier.id} />
          <input
            name="name"
            id={`tier-name-${tier.id}`}
            defaultValue={tier.name}
            maxLength={60}
            className="min-h-11 w-40 min-w-0 rounded-lg @max-4xl:flex-1 border border-border-strong bg-page px-2 py-1 text-sm outline-none focus:border-fg-faint"
          />
          {tier.isDefault && (
            <span
              title={labels.defaultHint}
              className="shrink-0 rounded-full border border-border-strong px-2 py-0.5 text-xs text-fg-subtle"
            >
              {labels.defaultBadge}
            </span>
          )}
        </form>
      </td>

      <td className="px-4 py-3 @max-4xl:p-0">
        <label className="mb-1 block text-xs font-semibold text-fg-muted @4xl:sr-only" htmlFor={`tier-limit-${tier.id}`}>
          {labels.limit}
        </label>
        <div className="flex items-center gap-2">
          <input
            form={`tier-${tier.id}`}
            name="quotaGib"
            id={`tier-limit-${tier.id}`}
            type="number"
            min={0}
            step="0.5"
            defaultValue={tier.quotaGib}
            className="min-h-11 w-24 min-w-0 rounded-lg @max-4xl:flex-1 border border-border-strong bg-page px-2 py-1 text-sm outline-none focus:border-fg-faint"
          />
          <span className="text-xs text-fg-subtle">{labels.unit}</span>
          <button
            form={`tier-${tier.id}`}
            type="submit"
            className="min-h-11 rounded-lg border border-border-strong bg-raised px-3 py-1 text-sm font-semibold text-fg-muted hover:border-accent hover:text-fg"
          >
            {labels.save}
          </button>
        </div>
      </td>

      <td className="px-4 py-3 text-fg-muted @max-4xl:p-0">{labels.accounts}</td>

      <td className={tier.isDefault ? "@max-4xl:hidden" : "px-4 py-3 @max-4xl:p-0"}>
        <div className="flex flex-col items-end gap-1 @max-4xl:items-start">
          <div className="flex flex-wrap items-center gap-2">
            {!tier.isDefault && (
              <form action={setDefaultTier}>
                <input type="hidden" name="id" value={tier.id} />
                <button
                  type="submit"
                  title={labels.defaultHint}
                  className="min-h-11 rounded-lg border border-border-strong px-3 py-1 text-sm text-fg-muted hover:border-fg-faint hover:text-fg"
                >
                  {labels.makeDefault}
                </button>
              </form>
            )}
            {/* The default tier cannot be deleted at all, so it gets no button
                rather than a button that always refuses. The in-use case still
                needs the server's answer — the count here could be stale. */}
            {!tier.isDefault && (
              <ConfirmForm
                action={deleteAction}
                message={labels.confirmDelete}
                confirmLabel={labels.delete}
              >
                <input type="hidden" name="id" value={tier.id} />
                <button
                  type="submit"
                  className="min-h-11 rounded-lg border border-border-strong px-3 py-1 text-sm text-danger-strong hover:border-danger"
                >
                  {labels.delete}
                </button>
              </ConfirmForm>
            )}
          </div>
          {error && <p className="text-xs text-danger">{error}</p>}
        </div>
      </td>
    </tr>
  );
}
