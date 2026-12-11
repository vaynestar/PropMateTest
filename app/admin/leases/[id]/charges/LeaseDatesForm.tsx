"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { adminUpdateLease } from "../../actions";

/**
 * Move-in and move-out dates, edited on the tenancy itself.
 *
 * The dates were reachable only from the `⋯` menu back on the Tenancies list
 * (user: "if click inside the row for details, should add in allow for
 * changing the move in and move out date as well, instead separate into ...").
 * Opening a tenancy to look at it and then having to go back a screen to
 * correct a date is the wrong way round. The `⋯` route still works — this is
 * an addition, not a replacement.
 *
 * The move-out date is not just a date: `updateLease` reads it as the switch
 * that ends the tenancy, and it frees the unit in the same transaction. That
 * is spelled out on the form, because a date field that silently ends a
 * tenancy is a trap.
 */
export default function LeaseDatesForm({
  lease,
}: {
  lease: {
    lease_id: string;
    move_in_date: string | null;
    move_out_date: string | null;
    status: string | null;
    unit_number: string;
    tenant_name: string;
  };
}) {
  const [state, formAction, isPending] = useActionState(adminUpdateLease, null);
  const router = useRouter();

  const [moveIn, setMoveIn] = useState(lease.move_in_date ?? "");
  const [moveOut, setMoveOut] = useState(lease.move_out_date ?? "");

  // Re-sync when the server sends new values down, so a save elsewhere on the
  // page is not overwritten by stale local state.
  useEffect(() => {
    setMoveIn(lease.move_in_date ?? "");
    setMoveOut(lease.move_out_date ?? "");
  }, [lease.move_in_date, lease.move_out_date]);

  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!state?.success) return;
    setJustSaved(true);
    // The unit's status and the tenancy's status both move with these dates,
    // and neither is rendered by this component.
    router.refresh();
    const t = setTimeout(() => setJustSaved(false), 2500);
    return () => clearTimeout(t);
  }, [state]);

  const dirty = moveIn !== (lease.move_in_date ?? "") || moveOut !== (lease.move_out_date ?? "");
  const willEnd = !!moveOut && !lease.move_out_date;
  const willReopen = !moveOut && !!lease.move_out_date;

  const field =
    "w-full rounded-xl bg-surface-container-high border border-outline-variant/60 px-3.5 py-2.5 text-sm text-on-surface outline-none focus:border-primary transition-colors";

  return (
    <div className="glass-card rounded-xl p-6">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="font-title-md text-title-md text-on-surface">Tenancy dates</h2>
          <p className="mt-0.5 text-xs text-on-surface-variant">
            {lease.tenant_name} in {lease.unit_number}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${
            lease.status === "Active"
              ? "bg-emerald-500/10 text-emerald-300"
              : "bg-surface-container-high text-on-surface-variant"
          }`}
        >
          {lease.status || "Active"}
        </span>
      </div>

      <form action={formAction} className="flex flex-col gap-4">
        <input type="hidden" name="lease_id" value={lease.lease_id} />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-on-surface">Move-in date</span>
            <input
              name="move_in_date"
              type="date"
              required
              value={moveIn}
              onChange={(e) => setMoveIn(e.target.value)}
              className={field}
            />
            <span className="text-[11px] text-on-surface-variant">Billing starts here</span>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-on-surface">Move-out date (optional)</span>
            <input
              name="move_out_date"
              type="date"
              min={moveIn || undefined}
              value={moveOut}
              onChange={(e) => setMoveOut(e.target.value)}
              className={field}
            />
            <span className="text-[11px] text-on-surface-variant">Leave blank while the tenancy runs</span>
          </label>
        </div>

        {/* Say what saving will do, before it is saved. */}
        {willEnd && (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
            Saving a move-out date ends this tenancy and frees {lease.unit_number}. Anything
            already invoiced stays owed.
          </p>
        )}
        {willReopen && (
          <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs leading-relaxed text-emerald-200">
            Clearing the move-out date puts this tenancy back to Active and marks{" "}
            {lease.unit_number} occupied again.
          </p>
        )}

        {state?.error && (
          <p
            role="alert"
            className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            {state.error}
          </p>
        )}

        <div className="flex items-center justify-end gap-3 border-t border-outline-variant/30 pt-4">
          {justSaved && (
            <span role="status" className="mr-auto flex items-center gap-1.5 text-xs text-emerald-300">
              <span className="material-symbols-outlined text-[16px]">check</span>
              Dates saved
            </span>
          )}
          {dirty && !justSaved && (
            <button
              type="button"
              onClick={() => {
                setMoveIn(lease.move_in_date ?? "");
                setMoveOut(lease.move_out_date ?? "");
              }}
              disabled={isPending}
              className="rounded-xl bg-surface-container-high px-4 py-2 text-xs font-semibold text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-50"
            >
              Undo
            </button>
          )}
          <button
            type="submit"
            disabled={isPending || !dirty}
            className="pressable flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-xs font-bold text-on-primary shadow-md transition-all hover:bg-primary/90 disabled:opacity-40"
          >
            {isPending && (
              <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
            )}
            Save dates
          </button>
        </div>
      </form>
    </div>
  );
}
