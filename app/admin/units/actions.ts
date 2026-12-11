"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { createUnit, updateUnit, deleteUnit } from "@/lib/unit-management";

/**
 * A unit with somebody living in it cannot be marked Vacant.
 *
 * Before this guard the change was accepted and written, and then `listUnits`
 * silently flipped it back to Occupied on the next page load, because that
 * function reconciles unit status against active tenancies. So the admin saw
 * the save succeed and the old value return, with nothing to explain why —
 * worse than a refusal, because it reads as the save having been lost.
 *
 * Vacant is the only status this blocks. Repair and Not Available are
 * legitimate on an occupied unit: a lift or an air-conditioner can be out of
 * service while the resident is still living there.
 */
async function assertVacatable(unitId: string, status: string) {
  if (status !== "Vacant") return;

  const lease = await prisma.tenantLease.findFirst({
    where: { unit_id: unitId, status: "Active" },
    select: { tenant: { select: { user_name: true } }, unit: { select: { unit_number: true } } },
  });
  if (!lease) return;

  throw new Error(
    `${lease.unit.unit_number} still has an active tenancy — ${lease.tenant.user_name} is living there. End the tenancy first, from Tenancies, and the unit becomes vacant on its own.`
  );
}

export async function addUnit(state: any, formData: FormData) {
  try {
    await requireUser(["Admin"]);
    
    const property_id = formData.get("property_id") as string || null;
    const unit_type = String(formData.get("unit_type") || "Standard");
    const floor_number = String(formData.get("floor_number"));
    const area_sqft = String(formData.get("area_sqft"));
    const monthly_rent = String(formData.get("monthly_rent") || "0");
    const status = String(formData.get("status") || "Vacant");
    const mode = String(formData.get("creation_mode") || "single");

    let count = 0;

    if (mode === "single") {
      const unit_number = String(formData.get("unit_number"));
      if (!unit_number) throw new Error("Unit Number is required.");
      
      await createUnit({
        property_id,
        unit_number,
        unit_type,
        floor_number,
        area_sqft,
        monthly_rent,
        status,
      });
      count = 1;
    } else {
      const prefix = String(formData.get("unit_prefix") || "");
      const startStr = String(formData.get("start_number") || "1");
      const endStr = String(formData.get("end_number") || "1");
      
      const startNum = parseInt(startStr, 10);
      const endNum = parseInt(endStr, 10);
      
      if (isNaN(startNum) || isNaN(endNum) || startNum > endNum) {
        throw new Error("Invalid start or end number range.");
      }
      
      const padLength = Math.max(startStr.length, endStr.length);
      
      for (let i = startNum; i <= endNum; i++) {
        const paddedNum = i.toString().padStart(padLength, "0");
        const unitNumber = `${prefix}${paddedNum}`;
        
        await createUnit({
          property_id,
          unit_number: unitNumber,
          unit_type,
          floor_number,
          area_sqft,
          monthly_rent,
          status,
        });
        count++;
      }
    }

    revalidatePath("/admin/units");
    revalidatePath("/admin/properties");
    return { success: true, message: `Successfully ${mode === "single" ? "added" : "generated"} ${count} unit${count === 1 ? '' : 's'}!` };
  } catch (error: any) {
    return { error: error.message || "Failed to add unit" };
  }
}

export async function updateUnitAction(state: any, formData: FormData) {
  try {
    await requireUser(["Admin"]);
    const unit_id = String(formData.get("unit_id") || "");
    if (!unit_id) throw new Error("Unit ID is required.");

    const property_id = (formData.get("property_id") as string) || null;
    const unit_number = String(formData.get("unit_number") || "");
    const unit_type = String(formData.get("unit_type") || "Standard");
    const floor_number = String(formData.get("floor_number") || "1");
    const area_sqft = String(formData.get("area_sqft") || "800");
    const monthly_rent = String(formData.get("monthly_rent") || "0");
    const status = String(formData.get("status") || "Vacant");

    // The edit modal can set the status too, so it needs the same guard as the
    // inline selector — otherwise the rule is enforced on one route only.
    await assertVacatable(unit_id, status);

    await updateUnit({
      unit_id,
      property_id,
      unit_number,
      unit_type,
      floor_number,
      area_sqft,
      monthly_rent,
      status,
    });

    revalidatePath("/admin/units");
    revalidatePath("/admin/properties");
    return { success: true, message: "Unit updated successfully!" };
  } catch (error: any) {
    return { error: error.message || "Failed to update unit" };
  }
}

export async function removeUnit(state: any, formData: FormData) {
  try {
    await requireUser(["Admin"]);
    const unitId = String(formData.get("unit_id"));
    if (unitId) {
      await deleteUnit(unitId);
    }
    revalidatePath("/admin/units");
    revalidatePath("/admin/properties");
    return { success: true, message: "Unit deleted successfully!" };
  } catch (error: any) {
    return { error: error.message || "Failed to delete unit" };
  }
}

export async function updateUnitStatusAction(state: any, formData: FormData) {
  try {
    await requireUser(["Admin"]);
    const unitId = String(formData.get("unit_id"));
    const status = String(formData.get("status"));

    if (!unitId || !status) {
      throw new Error("Unit ID and status are required.");
    }

    if (status === "Occupied") {
      const activeLease = await prisma.tenantLease.findFirst({
        where: { unit_id: unitId, status: "Active" }
      });
      if (!activeLease) {
        throw new Error("Unit cannot be marked as Occupied without an active lease. Please create a lease for this unit.");
      }
    }

    await assertVacatable(unitId, status);

    await prisma.unit.update({
      where: { unit_id: unitId },
      data: { status },
    });

    revalidatePath("/admin/units");
    revalidatePath("/admin/leases");
    return { success: true };
  } catch (error: any) {
    return { error: error.message || "Failed to update unit status" };
  }
}

/**
 * Save the free-text note explaining a non-standard status (why a unit is under
 * Repair, or who it is Reserved for). Kept when the status changes so the
 * history is not silently discarded.
 */
export async function updateUnitRemarkAction(state: any, formData: FormData) {
  try {
    const user = await requireUser(["Admin"]);
    const unitId = String(formData.get("unit_id") || "");
    const remark = String(formData.get("status_remark") || "").trim();

    if (!unitId) throw new Error("Unit ID is required.");
    if (remark.length > 500) {
      throw new Error("Note is too long - keep it to 500 characters or fewer.");
    }

    await prisma.unit.update({
      where: { unit_id: unitId },
      data: { status_remark: remark || null, modified_by: user.userId },
    });

    revalidatePath("/admin/units");
    return { success: true, remark: remark || null };
  } catch (error: any) {
    return { error: error.message || "Failed to save the note" };
  }
}
