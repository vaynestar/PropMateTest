"use server";

import { revalidatePath } from "next/cache";
import { createLease, updateLease, deleteLease, reassignLease } from "@/lib/lease-management";
import { getSessionUser, requireUser } from "@/lib/auth";
import prisma from "@/lib/prisma";

export async function adminCreateLease(state: any, formData: FormData) {
  try {
    const user = await getSessionUser();
    if (!user || user.role !== "Admin") {
      throw new Error("Unauthorized");
    }

    const unit_id = formData.get("unit_id") as string;
    const user_id = formData.get("user_id") as string;
    const move_in_date = formData.get("move_in_date") as string;
    const move_out_date = formData.get("move_out_date") as string;

    if (!unit_id || !user_id || !move_in_date) {
      throw new Error("Required fields missing");
    }

    const lease = await createLease({
      unit_id,
      user_id,
      move_in_date,
      move_out_date: move_out_date || undefined,
    }, user.userId);

    revalidatePath("/admin/leases");
    // The id goes back so the dialog can offer the next step - a lease bills
    // nothing until it has charges, and that page is where they are set up.
    return { success: true, leaseId: lease.lease_id };
  } catch (error: any) {
    return { error: error.message };
  }
}

export async function adminUpdateLease(state: any, formData: FormData) {
  try {
    const user = await getSessionUser();
    if (!user || user.role !== "Admin") {
      throw new Error("Unauthorized");
    }

    const lease_id = formData.get("lease_id") as string;
    const move_in_date = formData.get("move_in_date") as string;
    const move_out_date = formData.get("move_out_date") as string;

    if (!lease_id || !move_in_date) {
      throw new Error("Required fields missing");
    }

    await updateLease(lease_id, {
      move_in_date,
      move_out_date: move_out_date || null,
    }, user.userId);

    revalidatePath("/admin/leases");
    revalidatePath("/admin/tenants");
    /*
     * The dates are now edited from the tenancy's own page as well, and
     * `updateLease` moves the unit's status with them — so both of those have
     * to be refreshed, not just the list this action used to be called from.
     */
    revalidatePath(`/admin/leases/${lease_id}/charges`);
    revalidatePath("/admin/units");
    return { success: true };
  } catch (error: any) {
    return { error: error.message };
  }
}


/** Remove a lease created by mistake. Refuses once anything has been billed. */
export async function adminDeleteLease(state: any, formData: FormData) {
  try {
    await requireUser(["Admin"]);
    const lease_id = String(formData.get("lease_id") || "");
    if (!lease_id) throw new Error("Lease ID is required.");

    const { unit_number } = await deleteLease(lease_id);

    revalidatePath("/admin/leases");
    revalidatePath("/admin/units");
    revalidatePath("/admin/tenants");
    return { success: true, message: `Lease deleted. ${unit_number} is vacant again.` };
  } catch (error: any) {
    return { error: error.message || "Could not delete the lease" };
  }
}

/** Move a lease to a different unit or tenant, before anything is invoiced. */
export async function adminReassignLease(state: any, formData: FormData) {
  try {
    const user = await requireUser(["Admin"]);
    const lease_id = String(formData.get("lease_id") || "");
    const unit_id = String(formData.get("unit_id") || "");
    const user_id = String(formData.get("user_id") || "");
    if (!lease_id || !unit_id || !user_id) {
      throw new Error("Lease, unit and tenant are all required.");
    }

    await reassignLease(lease_id, { unit_id, user_id }, user.userId);

    revalidatePath("/admin/leases");
    revalidatePath("/admin/units");
    revalidatePath("/admin/tenants");
    return { success: true, message: "Lease updated." };
  } catch (error: any) {
    return { error: error.message || "Could not update the lease" };
  }
}

/**
 * End a tenancy (DEV-265).
 *
 * Not the same thing as `adminDeleteLease`, which removes the row and
 * refuses the moment an invoice exists — correctly, because deleting would
 * take billing history with it. Ending sets a move-out date and frees the
 * unit, and the arrears stay exactly where they are: still owed, still
 * chaseable, still on the ledger.
 *
 * `updateLease` already derives the status from the presence of a move-out
 * date and frees the unit when no other tenancy is active on it, so this is
 * that call with today's date rather than a second code path.
 */
export async function adminEndLease(
  leaseId: string,
  endOn?: string
): Promise<{ ok?: true; message?: string; error?: string }> {
  try {
    const user = await requireUser(["Admin"]);
    const id = leaseId.trim();
    if (!id) return { error: "Which tenancy?" };

    const lease = await prisma.tenantLease.findUnique({
      where: { lease_id: id },
      select: { move_in_date: true, status: true, unit: { select: { unit_number: true } } },
    });
    if (!lease) return { error: "That tenancy no longer exists." };
    if (lease.status !== "Active") return { error: "That tenancy has already ended." };

    // Malaysian calendar day, so "today" is today here and not in UTC.
    const today = endOn ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
    if (new Date(today) < new Date(lease.move_in_date)) {
      return { error: "A tenancy cannot end before it started." };
    }

    await updateLease(
      id,
      {
        move_in_date: lease.move_in_date.toISOString().slice(0, 10),
        move_out_date: today,
      },
      user.userId
    );

    revalidatePath("/admin/leases");
    revalidatePath("/admin/units");
    revalidatePath("/admin/tenants");
    return { ok: true, message: `${lease.unit.unit_number} is vacant again.` };
  } catch (error: any) {
    return { error: error?.message || "Could not end that tenancy." };
  }
}
