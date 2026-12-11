import { requireUser } from "@/lib/auth";
import { getReportsData, resolveReportWindow, isDateRangeKey, DateRangeKey } from "@/lib/reports";
import AdminReportsClient from "./AdminReportsClient";
import { getActivePropertyId } from "@/lib/property-context.server";

export const dynamic = "force-dynamic";

interface AdminReportsPageProps {
  searchParams: Promise<{
    propertyId?: string;
    dateRange?: string;
    from?: string;
    to?: string;
  }>;
}

export default async function AdminReportsPage({ searchParams }: AdminReportsPageProps) {
  await requireUser(["Admin"]);

  const resolvedParams = await searchParams;
  /*
   * The report opened on "All properties (aggregated)" while the top bar named
   * one, so the header said Testing over figures covering all four - 22 units
   * and arrears for units that are not in Testing at all. It follows the top
   * bar now; aggregating across the portfolio is still one click, but it is a
   * choice rather than a silent default that contradicts the header.
   */
  const propertyId = resolvedParams.propertyId
    ? resolvedParams.propertyId
    : (await getActivePropertyId()) ?? "ALL";
  const asked = (isDateRangeKey(resolvedParams.dateRange) ? resolvedParams.dateRange : "ytd") as DateRangeKey;
  const from = resolvedParams.from ?? null;
  const to = resolvedParams.to ?? null;

  /*
   * A custom range that does not parse falls back to year to date inside
   * resolveReportWindow. The screen must label what was counted, not what was
   * typed, so it takes the resolved key rather than the one in the URL.
   */
  const { dateRange } = resolveReportWindow(asked, from, to);
  const reportData = await getReportsData(propertyId, asked, from, to);

  return (
    <div className="mx-auto max-w-[1400px]">
      <AdminReportsClient
        data={reportData}
        currentPropertyId={propertyId}
        currentDateRange={dateRange}
        currentFrom={dateRange === "custom" ? from : null}
        currentTo={dateRange === "custom" ? to : null}
      />
    </div>
  );
}
