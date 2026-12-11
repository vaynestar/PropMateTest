import prisma from "@/lib/prisma";

export type DateRangeKey = "30d" | "quarter" | "ytd" | "all" | "custom";

export const DATE_RANGE_KEYS: DateRangeKey[] = ["30d", "quarter", "ytd", "all", "custom"];

export function isDateRangeKey(value: unknown): value is DateRangeKey {
  return typeof value === "string" && (DATE_RANGE_KEYS as string[]).includes(value);
}

/**
 * A Prisma filter for a date column, or null for "no limit".
 *
 * Every window is half-open: `gte` the first day, `lt` the day AFTER the last
 * one. That matters because these five columns are not the same type —
 * `invoice_date`, `payment_date` and `booking_date` are `@db.Date` (UTC
 * midnight of the Malaysian day) while `created_at` is a full `DateTime`. An
 * inclusive `lte: <last day>` would silently drop every ticket and visitor
 * logged after midnight on the closing day, which is all of them. `lt: <next
 * day>` is correct for both.
 */
export type ReportWindow = { gte?: Date; lt?: Date };

/** `YYYY-MM-DD` to the UTC midnight that stands for that Malaysian day. */
function parseDayMY(value?: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/**
 * The window a report counts over.
 *
 * `custom` is the only key with an end: the four presets all run to now, which
 * is why the printed coverage line used to read "… – today" for every one of
 * them. A custom range with a missing, malformed or backwards pair is not an
 * error the admin should have to read — it falls back to year to date, and the
 * returned `dateRange` says so, so the caller labels what it actually counted
 * rather than what was asked for.
 */
export function resolveReportWindow(
  dateRange: DateRangeKey = "ytd",
  from?: string | null,
  to?: string | null
): { dateRange: DateRangeKey; start: Date | null; endExclusive: Date | null; filter: ReportWindow | null } {
  if (dateRange === "custom") {
    const start = parseDayMY(from);
    const last = parseDayMY(to);
    if (start && last && start.getTime() <= last.getTime()) {
      const endExclusive = addDays(last, 1);
      return { dateRange: "custom", start, endExclusive, filter: { gte: start, lt: endExclusive } };
    }
    dateRange = "ytd";
  }

  const now = new Date();
  let start: Date | null = null;
  if (dateRange === "30d") start = addDays(now, -30);
  else if (dateRange === "quarter") start = addDays(now, -90);
  else if (dateRange === "ytd") start = new Date(now.getFullYear(), 0, 1);

  return { dateRange, start, endExclusive: null, filter: start ? { gte: start } : null };
}

export function getDateRangeBoundary(
  dateRange: DateRangeKey,
  from?: string | null,
  to?: string | null
): Date | null {
  return resolveReportWindow(dateRange, from, to).start;
}

export async function getReportsData(
  propertyId: string = "ALL",
  dateRange: DateRangeKey = "ytd",
  from?: string | null,
  to?: string | null
) {
  const window = resolveReportWindow(dateRange, from, to).filter;

  // Property filter predicate helpers
  const propertyWhere = propertyId !== "ALL" ? { property_id: propertyId } : {};
  const leasePropertyWhere = propertyId !== "ALL" ? { lease: { unit: { property_id: propertyId } } } : {};
  const ticketPropertyWhere = propertyId !== "ALL"
    ? {
        OR: [
          { property_id: propertyId },
          { unit: { property_id: propertyId } },
          { lease: { unit: { property_id: propertyId } } },
        ],
      }
    : {};
  const bookingPropertyWhere = propertyId !== "ALL"
    ? { facility: { property_id: propertyId } }
    : {};
  const visitorPropertyWhere = propertyId !== "ALL"
    ? {
        OR: [
          { property_id: propertyId },
          { lease: { unit: { property_id: propertyId } } },
        ],
      }
    : {};

  // -------------------------------------------------------------
  // 1. PROPERTIES & UNITS (Occupancy Analytics)
  // -------------------------------------------------------------
  const [properties, allUnits] = await Promise.all([
    prisma.propertyMaster.findMany({
      where: { is_archived: false },
      select: { property_id: true, property_name: true },
      orderBy: { property_name: "asc" },
    }),
    prisma.unit.findMany({
      where: propertyWhere,
      select: {
        unit_id: true,
        unit_number: true,
        status: true,
        monthly_rent: true,
        property_id: true,
        property: { select: { property_name: true } },
        leases: {
          where: { status: "Active" },
          select: { lease_id: true, tenant: { select: { user_name: true } } },
          take: 1,
        },
      },
    }),
  ]);

  const totalUnitsCount = allUnits.length;
  const occupiedUnitsCount = allUnits.filter((u) => u.status === "Occupied").length;
  const vacantUnitsCount = allUnits.filter((u) => u.status === "Vacant").length;
  const maintenanceUnitsCount = allUnits.filter((u) => u.status === "Maintenance" || u.status === "Reserved").length;
  const occupancyRate = totalUnitsCount > 0 ? Math.round((occupiedUnitsCount / totalUnitsCount) * 100) : 0;

  // -------------------------------------------------------------
  // 2. FINANCIAL & BILLING DATA
  // -------------------------------------------------------------
  const invoiceWhere: any = {
    ...leasePropertyWhere,
  };
  if (window) {
    invoiceWhere.invoice_date = window;
  }

  const invoices = await prisma.invoice.findMany({
    where: invoiceWhere,
    include: {
      lease: {
        include: {
          unit: { include: { property: true } },
          tenant: { select: { user_name: true, user_email: true, phone_number: true } },
        },
      },
      details: {
        include: { charge: true },
      },
      transactions: true,
    },
    orderBy: { invoice_date: "asc" },
  });

  let totalInvoicedAmount = 0;
  let totalCollectedAmount = 0;
  let totalOverdueAmount = 0;

  const chargeBreakdownMap: Record<string, number> = {};
  const monthlyFinancialMap: Record<string, { month: string; invoiced: number; collected: number }> = {};

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Aging buckets
  let agingCurrent = 0; // 0-30d overdue
  let aging30 = 0;      // 31-60d
  let aging60 = 0;      // 61-90d
  let aging90Plus = 0;  // 90d+

  const defaultersMap: Record<string, {
    unitNumber: string;
    propertyName: string;
    tenantName: string;
    overdueAmount: number;
    unpaidInvoicesCount: number;
    maxDaysOverdue: number;
  }> = {};

  for (const inv of invoices) {
    const invTotal = Number(inv.total_amount) || 0;
    totalInvoicedAmount += invTotal;

    const paidTx = inv.transactions.filter((t) => t.transaction_status === "Success" || t.transaction_status === "Completed");
    const paidSum = paidTx.reduce((sum, tx) => sum + (Number(tx.transaction_amount) || 0), 0);

    // If status is Paid or transactions exist
    const isPaid = inv.status === "Paid" || paidSum >= invTotal;
    const invCollected = isPaid ? invTotal : paidSum;
    totalCollectedAmount += invCollected;

    const invOutstanding = Math.max(0, invTotal - invCollected);
    const dueDate = new Date(inv.due_date);
    const isOverdue = inv.status === "Overdue" || (!isPaid && dueDate < today);

    if (isOverdue && invOutstanding > 0) {
      totalOverdueAmount += invOutstanding;

      const diffDays = Math.max(1, Math.floor((today.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24)));
      if (diffDays <= 30) agingCurrent += invOutstanding;
      else if (diffDays <= 60) aging30 += invOutstanding;
      else if (diffDays <= 90) aging60 += invOutstanding;
      else aging90Plus += invOutstanding;

      // Defaulter grouping
      const unitKey = inv.lease?.unit?.unit_id || inv.lease_id;
      if (!defaultersMap[unitKey]) {
        defaultersMap[unitKey] = {
          unitNumber: inv.lease?.unit?.unit_number || "N/A",
        // "Testing Condominium" was a seed property name hardcoded as a UI
        // fallback, and "Resident" invented a tenant who does not exist.
        propertyName: inv.lease?.unit?.property?.property_name || "—",
        tenantName: inv.lease?.tenant?.user_name || "No tenant on the lease",
          overdueAmount: 0,
          unpaidInvoicesCount: 0,
          maxDaysOverdue: 0,
        };
      }
      defaultersMap[unitKey].overdueAmount += invOutstanding;
      defaultersMap[unitKey].unpaidInvoicesCount += 1;
      defaultersMap[unitKey].maxDaysOverdue = Math.max(defaultersMap[unitKey].maxDaysOverdue, diffDays);
    }

    // Monthly chart bucket
    const d = new Date(inv.invoice_date);
    const monthKey = d.toLocaleString("en-US", { month: "short", year: "2-digit" });
    if (!monthlyFinancialMap[monthKey]) {
      monthlyFinancialMap[monthKey] = { month: monthKey, invoiced: 0, collected: 0 };
    }
    monthlyFinancialMap[monthKey].invoiced += invTotal;
    monthlyFinancialMap[monthKey].collected += invCollected;

    // Charge details breakdown
    for (const det of inv.details) {
      const chargeType = det.charge?.charge_type || det.charge?.charge_name || "General Maintenance";
      const detPrice = Number(det.total_price) || 0;
      chargeBreakdownMap[chargeType] = (chargeBreakdownMap[chargeType] || 0) + detPrice;
    }
  }

  const collectionRate = totalInvoicedAmount > 0
    ? Math.round((totalCollectedAmount / totalInvoicedAmount) * 100)
    : 0;

  const financialTrend = Object.values(monthlyFinancialMap);
  const chargeTypeDistribution = Object.entries(chargeBreakdownMap).map(([name, value]) => ({
    name,
    value: Math.round(value),
  }));

  const topDefaulters = Object.values(defaultersMap)
    .sort((a, b) => b.overdueAmount - a.overdueAmount)
    .slice(0, 10);

  // -------------------------------------------------------------
  // 3. MAINTENANCE & HELPDESK DATA
  // -------------------------------------------------------------
  const ticketWhere: any = {
    ...ticketPropertyWhere,
  };
  if (window) {
    ticketWhere.created_at = window;
  }

  const tickets = await prisma.ticket.findMany({
    where: ticketWhere,
    include: {
      lease: {
        include: {
          unit: { include: { property: true } },
          tenant: { select: { user_name: true } },
        },
      },
    },
    orderBy: { created_at: "desc" },
  });

  const totalTickets = tickets.length;
  const resolvedTickets = tickets.filter((t) => t.status === "Resolved" || t.status === "Closed");
  const inProgressTickets = tickets.filter((t) => t.status === "In Progress" || t.status === "Pending Parts" || t.status === "KIV");
  const openTickets = tickets.filter((t) => t.status === "Open");

  // Mean Time To Resolve (MTTR in hours)
  let totalResolutionHours = 0;
  let resolvedWithDatesCount = 0;

  for (const t of resolvedTickets) {
    if (t.resolved_at) {
      const hours = (new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()) / (1000 * 60 * 60);
      if (hours >= 0) {
        totalResolutionHours += hours;
        resolvedWithDatesCount++;
      }
    }
  }

  const avgResolutionHours = resolvedWithDatesCount > 0
    ? Math.round(totalResolutionHours / resolvedWithDatesCount)
    : 24;

  const resolutionRate = totalTickets > 0
    ? Math.round((resolvedTickets.length / totalTickets) * 100)
    : 100;

  // Category Breakdown
  const categoryCountMap: Record<string, { total: number; resolved: number }> = {};
  const priorityCountMap: Record<string, number> = { Urgent: 0, High: 0, Normal: 0, Low: 0 };

  for (const t of tickets) {
    const catName = t.ticket_category || "General";
    if (!categoryCountMap[catName]) {
      categoryCountMap[catName] = { total: 0, resolved: 0 };
    }
    categoryCountMap[catName].total++;
    if (t.status === "Resolved" || t.status === "Closed") {
      categoryCountMap[catName].resolved++;
    }

    let priority = t.priority || "Normal";
    if (priority === "Medium") priority = "Normal";
    if (priorityCountMap[priority] !== undefined) {
      priorityCountMap[priority]++;
    } else {
      priorityCountMap["Normal"] = (priorityCountMap["Normal"] || 0) + 1;
    }
  }

  const categoryBreakdown = Object.entries(categoryCountMap).map(([name, stats]) => ({
    name,
    total: stats.total,
    resolved: stats.resolved,
  })).sort((a, b) => b.total - a.total);

  const priorityBreakdown = Object.entries(priorityCountMap).map(([name, value]) => ({
    name,
    value,
  }));

  /*
   * AGENTS.md Rule 6, eleventh occurrence. These three lists were handed to
   * the client as whole Prisma rows, so Ticket.cost and the nested
   * unit.area_sqft / monthly_rent crossed the boundary as Decimal - 60 console
   * errors per load. Each view reads a handful of fields; it gets those.
   */
  const unresolvedUrgentTickets = tickets
    .filter(
      (t) =>
        (t.priority === "Urgent" || t.priority === "High") &&
        t.status !== "Resolved" &&
        t.status !== "Closed"
    )
    .slice(0, 5)
    .map((t: any) => ({
      ticket_id: t.ticket_id,
      title: t.title,
      ticket_category: t.ticket_category,
      priority: t.priority,
      status: t.status,
      location_type: t.location_type,
      location_detail: t.location_detail,
      created_at: t.created_at,
      resolved_at: t.resolved_at,
      cost: t.cost === null || t.cost === undefined ? null : Number(t.cost),
      reporter: t.reporter ? { user_name: t.reporter.user_name } : null,
      unit: t.unit ? { unit_number: t.unit.unit_number } : null,
      lease: t.lease?.unit
        ? { unit: { unit_number: t.lease.unit.unit_number } }
        : null,
    }));

  // -------------------------------------------------------------
  // 4. FACILITIES & BOOKINGS DATA
  // -------------------------------------------------------------
  const bookingWhere: any = {
    ...bookingPropertyWhere,
  };
  if (window) {
    bookingWhere.booking_date = window;
  }

  const bookings = await prisma.booking.findMany({
    where: bookingWhere,
    include: {
      facility: { include: { property: true } },
      lease: {
        include: {
          unit: true,
          tenant: { select: { user_name: true } },
        },
      },
    },
    orderBy: { booking_date: "desc" },
  });

  const totalBookings = bookings.length;
  const confirmedBookings = bookings.filter((b) => b.booking_status === "Confirmed" || b.booking_status === "Approved");

  let totalBookingHours = 0;
  const facilityUsageMap: Record<string, { count: number; hours: number }> = {};
  const timeSlotMap: Record<string, number> = {
    "Morning (08:00 - 12:00)": 0,
    "Afternoon (12:00 - 17:00)": 0,
    "Evening (17:00 - 22:00)": 0,
  };

  for (const b of bookings) {
    const start = new Date(b.start_time);
    const end = new Date(b.end_time);
    const durationHours = Math.max(1, (end.getTime() - start.getTime()) / (1000 * 60 * 60));
    totalBookingHours += durationHours;

    const facName = b.facility?.facility_name || "Facility";
    if (!facilityUsageMap[facName]) {
      facilityUsageMap[facName] = { count: 0, hours: 0 };
    }
    facilityUsageMap[facName].count++;
    facilityUsageMap[facName].hours += durationHours;

    const startHour = start.getHours();
    if (startHour < 12) timeSlotMap["Morning (08:00 - 12:00)"]++;
    else if (startHour < 17) timeSlotMap["Afternoon (12:00 - 17:00)"]++;
    else timeSlotMap["Evening (17:00 - 22:00)"]++;
  }

  const amenityUsage = Object.entries(facilityUsageMap).map(([name, data]) => ({
    name,
    count: data.count,
    hours: Math.round(data.hours),
  })).sort((a, b) => b.hours - a.hours);

  const timeSlotDistribution = Object.entries(timeSlotMap).map(([slot, count]) => ({
    slot,
    count,
  }));

  // -------------------------------------------------------------
  // 5. VISITORS & GUARDHOUSE SECURITY DATA
  // -------------------------------------------------------------
  const visitorWhere: any = {
    ...visitorPropertyWhere,
  };
  if (window) {
    visitorWhere.created_at = window;
  }

  const visitors = await prisma.visitor.findMany({
    where: visitorWhere,
    include: {
      lease: {
        include: {
          unit: { include: { property: true } },
          tenant: { select: { user_name: true } },
        },
      },
      property: true,
    },
    orderBy: { created_at: "desc" },
  });

  const totalVisitors = visitors.length;
  const activeInside = visitors.filter((v) => v.check_in_time && !v.check_out_time).length;
  const checkedOutCount = visitors.filter((v) => v.check_out_time).length;

  const visitorTypeMap: Record<string, number> = {};
  const dailyVisitorTrafficMap: Record<string, number> = {};

  for (const v of visitors) {
    const vType = v.visitor_type || "Guest";
    visitorTypeMap[vType] = (visitorTypeMap[vType] || 0) + 1;

    const dateKey = new Date(v.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    dailyVisitorTrafficMap[dateKey] = (dailyVisitorTrafficMap[dateKey] || 0) + 1;
  }

  const visitorTypeDistribution = Object.entries(visitorTypeMap).map(([type, count]) => ({
    type,
    count,
  }));

  const visitorTrafficTrend = Object.entries(dailyVisitorTrafficMap).map(([date, count]) => ({
    date,
    count,
  }));

  const activeVisitorsList = visitors
    .filter((v) => v.check_in_time && !v.check_out_time)
    .slice(0, 10)
    .map((v: any) => ({
      visitor_id: v.visitor_id,
      visitor_name: v.visitor_name,
      visitor_type: v.visitor_type,
      visitor_ic_no: v.visitor_ic_no,
      vehicle_plate: v.vehicle_plate,
      destination: v.destination,
      visit_purpose: v.visit_purpose,
      visit_date: v.visit_date,
      check_in_time: v.check_in_time,
      check_out_time: v.check_out_time,
      status: v.status,
      lease: v.lease?.unit
        ? {
            unit: { unit_number: v.lease.unit.unit_number },
            tenant: v.lease.tenant ? { user_name: v.lease.tenant.user_name } : null,
          }
        : null,
    }));

  return {
    dateRange,
    propertyId,
    properties,
    overview: {
      totalUnitsCount,
      occupiedUnitsCount,
      vacantUnitsCount,
      maintenanceUnitsCount,
      occupancyRate,
      collectionRate,
      totalInvoicedAmount,
      totalCollectedAmount,
      totalOverdueAmount,
      resolutionRate,
      avgResolutionHours,
      totalTickets,
      resolvedTicketsCount: resolvedTickets.length,
      activeCheckedInCount: activeInside,
      totalVisitorsCount: totalVisitors,
      checkedOutCount,
      unresolvedUrgentTickets,
      topDefaulters,
    },
    financial: {
      totalInvoiced: totalInvoicedAmount,
      totalCollected: totalCollectedAmount,
      totalOverdue: totalOverdueAmount,
      collectionRate,
      agingReceivables: {
        current: agingCurrent,
        days30: aging30,
        days60: aging60,
        days90Plus: aging90Plus,
      },
      trend: financialTrend,
      chargeDistribution: chargeTypeDistribution,
      topDefaulters,
    },
    maintenance: {
      totalTickets,
      resolvedCount: resolvedTickets.length,
      inProgressCount: inProgressTickets.length,
      openCount: openTickets.length,
      resolutionRate,
      avgResolutionHours,
      categoryBreakdown,
      priorityBreakdown,
      unresolvedUrgentTickets,
    },
    facilities: {
      totalBookings,
      confirmedCount: confirmedBookings.length,
      totalHours: Math.round(totalBookingHours),
      amenityUsage,
      timeSlotDistribution,
      bookingsList: bookings.slice(0, 10).map((b: any) => ({
        booking_id: b.booking_id,
        booking_date: b.booking_date,
        start_time: b.start_time,
        end_time: b.end_time,
        booking_status: b.booking_status,
        purpose: b.purpose,
        pax_count: b.pax_count,
        facility: b.facility
          ? {
              facility_name: b.facility.facility_name,
              facility_type: b.facility.facility_type,
              property: b.facility.property
                ? { property_name: b.facility.property.property_name }
                : null,
            }
          : null,
        lease: b.lease
          ? {
              tenant: b.lease.tenant ? { user_name: b.lease.tenant.user_name } : null,
              unit: b.lease.unit ? { unit_number: b.lease.unit.unit_number } : null,
            }
          : null,
      })),
    },
    visitors: {
      totalVisitors,
      activeInside,
      checkedOutCount,
      typeDistribution: visitorTypeDistribution,
      trafficTrend: visitorTrafficTrend,
      activeVisitorsList,
    },
  };
}
