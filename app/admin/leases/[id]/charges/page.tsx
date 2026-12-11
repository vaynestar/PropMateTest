import prisma from "@/lib/prisma";
import ScrollHint from "@/components/ui/ScrollHint";
import { requireUser } from "@/lib/auth";
import { isUuid } from "@/lib/uuid";
import { notFound } from "next/navigation";
import Link from "next/link";
import AddLeaseChargeForm from "./AddLeaseChargeForm";
import LeaseDatesForm from "./LeaseDatesForm";
import { removeLeaseChargeAction } from "./actions";
import { isoDateMY } from "@/lib/short-date";

export const dynamic = "force-dynamic";

export default async function LeaseChargesPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser(["Admin"]);
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const lease = await prisma.tenantLease.findUnique({
    where: { lease_id: id },
    include: {
      tenant: true,
      unit: { include: { property: true } },
      lease_charges: {
        include: { charge: true },
        orderBy: { created_at: "asc" }
      }
    }
  });

  if (!lease) {
    return <div className="p-8 text-white">Lease not found</div>;
  }

  /*
   * AGENTS.md Rule 6 — Decimal must not cross into a Client Component.
   *
   * These rows went to <AddLeaseChargeForm /> raw, and every page load logged
   * "Only plain objects can be passed to Client Components" because
   * default_amount is a Prisma Decimal. Found by the UAT console sweep
   * (DEV-283). Narrowed to the four fields the form actually reads.
   */
  const chargeRows = await prisma.chargeMaster.findMany({
    where: { is_active: true, charge_type: "Recurring" },
    orderBy: { charge_name: "asc" },
    select: {
      charge_id: true,
      charge_name: true,
      charge_type: true,
      default_amount: true,
    },
  });
  const activeCharges = chargeRows.map((c) => ({
    ...c,
    default_amount: Number(c.default_amount),
  }));

  return (
    <div className="flex flex-col gap-stack-lg animate-fade-in">
      <div className="flex items-center gap-4">
        <Link
          href="/admin/leases"
          className="w-10 h-10 rounded-full flex items-center justify-center bg-surface-container-high text-on-surface-variant hover:bg-surface-container-highest transition-colors"
        >
          <span className="material-symbols-outlined text-[20px]">
            arrow_back
          </span>
        </Link>
        <div className="flex-1 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="font-headline-lg text-headline-lg text-on-surface">
              Tenant Billing Details Setup
            </h1>
            <p className="font-body-md text-body-md text-on-surface-variant mt-1">
              Setup default monthly charges for {lease.tenant.user_name} ({lease.unit.property.property_name} - Unit {lease.unit.unit_number})
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/admin/billing/recurring-charges"
              className="px-3 py-2 rounded-lg bg-surface-container-high border border-outline-variant/60 hover:border-primary text-xs font-semibold text-on-surface transition-colors flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px] text-primary">autorenew</span>
              Recurring Charges
            </Link>
            {/* Was "Billing Details" -> the full invoice list for every tenant. */}
            <Link
              href={`/admin/invoices?lease=${lease.lease_id}`}
              className="px-3 py-2 rounded-lg bg-primary/10 hover:bg-primary/20 border border-primary/30 text-xs font-semibold text-primary transition-colors flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px]">receipt_long</span>
              This lease&apos;s invoices
            </Link>
          </div>
        </div>
      </div>

      {/*
        The dates come first: they decide whether this tenancy is running at
        all, and the charges below only mean anything while it is.

        `move_in_date` / `move_out_date` are `@db.Date`, which Prisma hands
        back as UTC midnight of the Malaysian day — so the ISO string for the
        date input goes through `isoDateMY`, not `toISOString().slice(0, 10)`
        (AGENTS.md, Malaysian-date convention).
      */}
      <LeaseDatesForm
        lease={{
          lease_id: lease.lease_id,
          move_in_date: lease.move_in_date ? isoDateMY(lease.move_in_date) : null,
          move_out_date: lease.move_out_date ? isoDateMY(lease.move_out_date) : null,
          status: lease.status,
          unit_number: lease.unit.unit_number,
          tenant_name: lease.tenant.user_name,
        }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 glass-card rounded-xl p-0 overflow-hidden">
          <div className="px-6 py-4 border-b border-outline-variant/30 bg-surface-container-low">
            <h2 className="font-title-md text-title-md text-on-surface">Recurring charges</h2>
          </div>
          <ScrollHint>
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-surface-container/50 border-b border-outline-variant text-on-surface-variant">
                <tr>
                  <th className="px-6 py-3 font-medium">Charge name</th>
                  <th className="px-6 py-3 font-medium text-center">Quantity</th>
                  <th className="px-6 py-3 font-medium text-right">Unit price</th>
                  <th className="px-6 py-3 font-medium text-right">Total</th>
                  <th className="px-6 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/30">
                {lease.lease_charges.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-8 text-center text-on-surface-variant">
                      No recurring charges set up. Click add to configure the monthly bill.
                    </td>
                  </tr>
                ) : (
                  lease.lease_charges.map((lc) => (
                    <tr key={lc.lease_charge_id} className="hover:bg-surface-container-low/50 transition-colors">
                      <td className="px-6 py-4 font-medium text-on-surface">{lc.charge.charge_name}</td>
                      <td className="px-6 py-4 text-on-surface-variant text-center">{Number(lc.quantity)}</td>
                      <td className="px-6 py-4 text-on-surface-variant text-right">RM {Number(lc.amount).toFixed(2)}</td>
                      <td className="px-6 py-4 font-medium text-on-surface text-right">
                        RM {(Number(lc.quantity) * Number(lc.amount)).toFixed(2)}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <form action={removeLeaseChargeAction}>
                          <input type="hidden" name="lease_charge_id" value={lc.lease_charge_id} />
                          <input type="hidden" name="lease_id" value={id} />
                          <button type="submit" className="text-rose-400 hover:text-rose-300 p-1">
                            <span className="material-symbols-outlined text-[18px]">delete</span>
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))
                )}
                {lease.lease_charges.length > 0 && (
                  <tr className="bg-surface-container-low/30">
                    <td colSpan={3} className="px-6 py-4 font-bold text-on-surface text-right">Monthly Total:</td>
                    <td className="px-6 py-4 font-bold text-emerald-400 text-right">
                      RM {lease.lease_charges.reduce((sum, lc) => sum + (Number(lc.quantity) * Number(lc.amount)), 0).toFixed(2)}
                    </td>
                    <td></td>
                  </tr>
                )}
              </tbody>
            </table>
          </ScrollHint>
        </div>

        <AddLeaseChargeForm lease_id={id} activeCharges={activeCharges} />
      </div>
    </div>
  );
}
