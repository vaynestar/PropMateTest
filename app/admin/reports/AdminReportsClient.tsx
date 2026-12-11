"use client";

import { useState, useTransition } from "react";
import ScrollHint from "@/components/ui/ScrollHint";
import ReportLibrary from "@/components/reports/ReportLibrary";
import ReportShelf from "@/components/reports/ReportShelf";
import { RANGE_LABEL } from "@/lib/reports/catalog";
import { todayISOMY, dayMonth } from "@/lib/short-date";
import { useRouter, useSearchParams } from "next/navigation";
import OverviewReportView from "@/components/reports/OverviewReportView";
import FinancialsReportView from "@/components/reports/FinancialsReportView";
import MaintenanceReportView from "@/components/reports/MaintenanceReportView";
import FacilitiesReportView from "@/components/reports/FacilitiesReportView";
import VisitorsReportView from "@/components/reports/VisitorsReportView";
import { BTN, PageHeader } from "@/components/admin/ui";

interface AdminReportsClientProps {
  data: any;
  currentPropertyId: string;
  currentDateRange: string;
  currentFrom?: string | null;
  currentTo?: string | null;
}

const TABS = [
  { id: "overview", label: "Executive Overview", icon: "dashboard" },
  { id: "financials", label: "Financials & Billing", icon: "payments" },
  { id: "maintenance", label: "Helpdesk & SLA", icon: "build" },
  { id: "facilities", label: "Facility Bookings", icon: "apartment" },
  { id: "visitors", label: "Visitors & Security", icon: "badge" },
];

export default function AdminReportsClient({
  data,
  currentPropertyId,
  currentDateRange,
  currentFrom = null,
  currentTo = null,
}: AdminReportsClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [isPending, startTransition] = useTransition();

  /*
   * The four presets all run to today, so until now there was no way to report
   * on a window that has closed - last month, the quarter that ended, the span
   * a committee is asking about. "Custom range" is the fifth option and the
   * only one with an end date; the rest of the screen does not change.
   */
  const today = todayISOMY();
  const [draftFrom, setDraftFrom] = useState(currentFrom ?? "");
  const [draftTo, setDraftTo] = useState(currentTo ?? today);
  const [pickingCustom, setPickingCustom] = useState(currentDateRange === "custom");

  const customReady = Boolean(draftFrom && draftTo && draftFrom <= draftTo);
  const customBackwards = Boolean(draftFrom && draftTo && draftFrom > draftTo);
  const customApplied =
    currentDateRange === "custom" && currentFrom === draftFrom && currentTo === draftTo;

  const propertyLabel =
    currentPropertyId === "ALL"
      ? "All properties"
      : data.properties?.find((p: any) => p.property_id === currentPropertyId)?.property_name ??
        "This property";

  const handleFilterChange = (
    newPropertyId?: string,
    newDateRange?: string,
    custom?: { from: string; to: string }
  ) => {
    const propId = newPropertyId !== undefined ? newPropertyId : currentPropertyId;
    const range = newDateRange !== undefined ? newDateRange : currentDateRange;

    const params = new URLSearchParams(searchParams?.toString() || "");
    if (propId === "ALL") params.delete("propertyId");
    else params.set("propertyId", propId);

    if (range === "ytd") params.delete("dateRange");
    else params.set("dateRange", range);

    if (range === "custom" && custom) {
      params.set("from", custom.from);
      params.set("to", custom.to);
    } else {
      params.delete("from");
      params.delete("to");
    }

    startTransition(() => {
      router.push(`/admin/reports?${params.toString()}`);
    });
  };

  const applyCustom = () => {
    if (!customReady) return;
    handleFilterChange(undefined, "custom", { from: draftFrom, to: draftTo });
  };

  /* What the header and every printed sheet will say this report covers. */
  const rangeLabel =
    currentDateRange === "custom" && currentFrom && currentTo
      ? `${dayMonth(currentFrom, true)} to ${dayMonth(currentTo, true)}`
      : RANGE_LABEL[currentDateRange] ?? currentDateRange;

  // CSV Export Utility
  /*
   * A value beginning with = + - or @ is executed as a formula when the file is
   * opened in Excel or Sheets, and these rows carry names and unit numbers that
   * a person typed. Prefixing with an apostrophe keeps them as text.
   */
  const csvSafe = (value: unknown) => {
    const text = String(value ?? "");
    return /^[=+@-]/.test(text) ? "'" + text : text;
  };

  const handleExportCSV = () => {
    let csvContent = "";
    // The export is named for the Malaysian day it was run, not the UTC one:
    // before 8am those differ, and the filename is the evidence (DEV-283).
    const timestamp = todayISOMY();
    let filename = `PropMate_Report_${activeTab}_${timestamp}.csv`;

    if (activeTab === "financials") {
      csvContent += "Category,Type,Amount (RM)\n";
      csvContent += `Total Invoiced,Gross Billed,${data.financial.totalInvoiced}\n`;
      csvContent += `Total Collected,Paid Collections,${data.financial.totalCollected}\n`;
      csvContent += `Total Overdue,Outstanding Past Due,${data.financial.totalOverdue}\n`;
      csvContent += `Aging 0-30 Days,Current Overdue,${data.financial.agingReceivables.current}\n`;
      csvContent += `Aging 31-60 Days,Mid Overdue,${data.financial.agingReceivables.days30}\n`;
      csvContent += `Aging 61-90 Days,Late Overdue,${data.financial.agingReceivables.days60}\n`;
      csvContent += `Aging 90+ Days,Owing over 90 days,${data.financial.agingReceivables.days90Plus}\n\n`;

      csvContent += "Top Outstanding Defaulters\nUnit,Resident,Property,Overdue Amount (RM),Max Days Overdue\n";
      data.financial.topDefaulters?.forEach((d: any) => {
        csvContent += `"${d.unitNumber}","${d.tenantName}","${d.propertyName}",${d.overdueAmount},${d.maxDaysOverdue}\n`;
      });
    } else if (activeTab === "maintenance") {
      csvContent += "Category,Total Logged,Resolved\n";
      data.maintenance.categoryBreakdown?.forEach((c: any) => {
        csvContent += `"${c.name}",${c.total},${c.resolved}\n`;
      });
    } else if (activeTab === "facilities") {
      csvContent += "Amenity Name,Total Bookings,Cumulative Hours\n";
      data.facilities.amenityUsage?.forEach((f: any) => {
        csvContent += `"${f.name}",${f.count},${f.hours}\n`;
      });
    } else if (activeTab === "visitors") {
      csvContent += "Visitor Type,Total Passes\n";
      data.visitors.typeDistribution?.forEach((t: any) => {
        csvContent += `"${t.type}",${t.count}\n`;
      });
      csvContent += "\nCurrently Inside Active Visitors\nVisitor Name,Type,IC,Vehicle Plate,Destination\n";
      data.visitors.activeVisitorsList?.forEach((v: any) => {
        csvContent += `"${v.visitor_name}","${v.visitor_type}","${v.visitor_ic_no || ""}","${v.vehicle_plate || ""}","${v.destination || ""}"\n`;
      });
    } else {
      // Overview
      csvContent += "Metric,Value\n";
      csvContent += `Occupancy Rate,${data.overview.occupancyRate}%\n`;
      csvContent += `Total Units,${data.overview.totalUnitsCount}\n`;
      csvContent += `Occupied Units,${data.overview.occupiedUnitsCount}\n`;
      csvContent += `Vacant Units,${data.overview.vacantUnitsCount}\n`;
      csvContent += `Collection Rate,${data.overview.collectionRate}%\n`;
      csvContent += `Total Billed (RM),${data.overview.totalInvoicedAmount}\n`;
      csvContent += `Total Collected (RM),${data.overview.totalCollectedAmount}\n`;
      csvContent += `Total Overdue (RM),${data.overview.totalOverdueAmount}\n`;
      csvContent += `Maintenance Resolution Rate,${data.overview.resolutionRate}%\n`;
      csvContent += `Average Hours To Resolve A Ticket,${data.overview.avgResolutionHours}\n`;
      csvContent += `Active Visitors Inside,${data.overview.activeCheckedInCount}\n`;
    }

    /*
     * Was a data: URI, which browsers cap at a couple of megabytes and some
     * block for downloads outright - a long arrears table would have been
     * silently truncated. A Blob has no such limit. The BOM makes Excel read
     * it as UTF-8, so Malaysian names with accents survive.
     */
    const blob = new Blob(["﻿" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Reports"
        subtitle="How the property is doing over the period you choose."
        actions={
          <>
            <button type="button" onClick={handleExportCSV} className={BTN.secondary}>
              <span className="material-symbols-outlined text-[18px] text-primary">download</span>
              Export CSV
            </button>
            {/*
             * Was window.print() on this page, which printed the dark dashboard
             * because the app has no print stylesheet (DEV-248). Then one
             * ten-page document covering every module, which the user did not
             * want either: "module based, no need so details ... 5 to 10
             * reports to view that will be commonly used" (DEV-249). This opens
             * the library, carrying the filters currently on screen.
             */}
            <ReportLibrary
              propertyId={currentPropertyId}
              dateRange={currentDateRange}
              rangeLabel={rangeLabel}
              from={currentFrom}
              to={currentTo}
              propertyLabel={propertyLabel}
            />
          </>
        }
      />

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-outline-variant/50 bg-surface-container p-2.5 text-xs sm:gap-3 sm:p-3.5">
        {/* Left: Property Selector */}
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <span className="text-on-surface-variant font-medium shrink-0">Property:</span>
          <select
            value={currentPropertyId}
            onChange={(e) => handleFilterChange(e.target.value, undefined)}
            className="bg-surface-container-high border border-outline-variant/60 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-primary cursor-pointer w-full sm:w-56"
          >
            <option value="ALL">All Properties (Aggregated)</option>
            {data.properties?.map((p: any) => (
              <option key={p.property_id} value={p.property_id}>
                {p.property_name}
              </option>
            ))}
          </select>
        </div>

        {/* Right: Date Range Selector */}
        <div className="flex items-center gap-1 rounded-xl border border-outline-variant/40 bg-surface-container-high p-1 w-full justify-between sm:w-auto sm:justify-start">
          {Object.entries(RANGE_LABEL).map(([id, label]) => ({ id, label })).map((r) => (
            <button
              type="button"
              key={r.id}
              onClick={() => {
                if (r.id === "custom") {
                  /* Opening the picker does not run the report. Nothing moves
                     until there are two days and Apply is pressed. */
                  setPickingCustom(true);
                  return;
                }
                setPickingCustom(false);
                handleFilterChange(undefined, r.id);
              }}
              aria-pressed={currentDateRange === r.id}
              className={`inline-flex h-9 items-center rounded-lg px-3 text-xs font-semibold transition-colors ${
                currentDateRange === r.id
                  ? "bg-primary text-on-primary shadow-xs"
                  : "text-on-surface-variant hover:text-white"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* The two days, revealed only when a custom range is being set. */}
      {pickingCustom && (
        <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-surface-container p-3.5 text-xs sm:flex-row sm:items-center sm:gap-4">
          <div className="flex flex-1 flex-col gap-1.5 sm:max-w-[200px]">
            <label htmlFor="report-from" className="font-semibold text-on-surface">
              From
            </label>
            <input
              id="report-from"
              type="date"
              value={draftFrom}
              max={draftTo || today}
              onChange={(e) => setDraftFrom(e.target.value)}
              className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-2 text-xs text-white focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-1 flex-col gap-1.5 sm:max-w-[200px]">
            <label htmlFor="report-to" className="font-semibold text-on-surface">
              To
            </label>
            <input
              id="report-to"
              type="date"
              value={draftTo}
              min={draftFrom || undefined}
              onChange={(e) => setDraftTo(e.target.value)}
              className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-2 text-xs text-white focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={applyCustom}
              disabled={!customReady || customApplied || isPending}
              className={`${BTN.primary} h-9 disabled:cursor-not-allowed disabled:opacity-40`}
            >
              <span className="material-symbols-outlined text-[18px]">done</span>
              {customApplied ? "Applied" : "Apply"}
            </button>
            <button
              type="button"
              onClick={() => {
                setPickingCustom(false);
                if (currentDateRange === "custom") handleFilterChange(undefined, "ytd");
              }}
              className={`${BTN.secondary} h-9`}
            >
              Cancel
            </button>
          </div>

          <p className="text-[11px] text-on-surface-variant sm:ml-auto sm:max-w-[240px] sm:text-right">
            {customBackwards
              ? "The From day is after the To day."
              : customReady
              ? `Counts everything dated ${dayMonth(draftFrom, true)} to ${dayMonth(draftTo, true)}, both days included.`
              : "Pick both days. Arrears and occupancy always show today's position, whatever window you choose."}
          </p>
        </div>
      )}

      {/* Revalidation Loading Indicator */}
      {isPending && (
        <div className="p-2 rounded-xl bg-primary/10 border border-primary/20 text-primary text-xs flex items-center justify-center gap-2 animate-in fade-in">
          <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
          <span>Aggregating analytics records from database...</span>
        </div>
      )}

      {/*
        The nine printable reports, on the page (DEV-273). They were behind a
        button and a modal — one click and one dismissal away from the thing
        the screen is named after. The analysis below is still the analysis;
        this is the shelf you came for.
      */}
      <ReportShelf
        propertyId={currentPropertyId}
        dateRange={currentDateRange}
        rangeLabel={rangeLabel}
        from={currentFrom}
        to={currentTo}
      />

      {/* Tab Navigation */}
      <ScrollHint className="border-b border-outline-variant/30 pb-1">
        <div className="flex items-center gap-1">
        {TABS.map((t) => (
          <button
            type="button"
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 shrink-0 transition-all ${
              activeTab === t.id
                ? "bg-primary text-on-primary shadow-sm"
                : "text-on-surface-variant hover:text-white hover:bg-surface-container"
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">{t.icon}</span>
            <span>{t.label}</span>
          </button>
        ))}
        </div>
      </ScrollHint>

      {/* Render Active Tab View */}
      <div>
        {activeTab === "overview" && <OverviewReportView data={data} />}
        {activeTab === "financials" && <FinancialsReportView data={data} />}
        {activeTab === "maintenance" && <MaintenanceReportView data={data} />}
        {activeTab === "facilities" && <FacilitiesReportView data={data} />}
        {activeTab === "visitors" && <VisitorsReportView data={data} />}
      </div>
    </div>
  );
}
