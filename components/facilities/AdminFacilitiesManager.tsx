"use client";

import { useState, useMemo, useTransition, useRef, useEffect, useActionState } from "react";
import FacilityPhotoField from "./FacilityPhotoField";
import CoverThumb, { DEFAULT_FACILITY_COVER } from "@/components/ui/CoverThumb";
import FacilityServiceTable, { serviceState, type ServiceRow } from "./FacilityServiceTable";
import ExpandableForm, { useCloseForm } from "@/components/layout/ExpandableForm";
import { todayISOMY } from "@/lib/short-date";
import { parseOperationDays } from "@/lib/operation-days";
import FacilityTypeCombobox from "@/components/facilities/FacilityTypeCombobox";
import {
  addFacilityAction,
  editFacilityAction,
  deleteFacilityAction,
  toggleMaintenanceAction,
  logMaintenanceAction,
  scheduleNextServiceAction,
  setFacilityClosureAction,
} from "@/app/admin/facilities/actions";
import { closureLabel, closedNow, hasClosure } from "@/lib/facility-closure";

/**
 * Hands the dialog's own close function back up to the manager (DEV-283).
 *
 * Creating a facility worked but said nothing: the dialog stayed open, the
 * fields blanked, and the success toast rendered behind it — so the only
 * evidence of a save was the form going empty, which reads exactly like a
 * form that failed. Every other create flow in the panel closes and confirms.
 *
 * `useCloseForm` is the mechanism ExpandableForm already provides for this,
 * but it is a context hook and the form here is inline in the manager rather
 * than a child component, so it cannot be called where it is needed. This
 * renders inside the dialog, reads the context there, and passes it out.
 */
function CloseBridge({ onReady }: { onReady: (close: () => void) => void }) {
  const close = useCloseForm();
  useEffect(() => {
    onReady(close);
  }, [close, onReady]);
  return null;
}

/*
 * The accent rail used to be a colour hashed from the facility TYPE (DEV-86),
 * with a glow shadow - decoration carrying no information, on a page where the
 * question is which facilities are open. It could also land on violet, the
 * brand primary reserved for actions. The rail now carries status, matching
 * how the Units module uses it.
 */

/**
 * "Mon Tue Wed Thu Fri Sat Sun" is 27 characters against a label on a card
 * four to a row - it wrapped under "Days" and collided with it. A consecutive
 * run collapses to a range, and the full week says so in two words.
 */
function formatOpenDays(days: string[]): string {
  const nums = parseOperationDays(days.join(","));
  if (nums.length === 0) return "—";
  if (nums.length === 7) return "Every day";
  const label = (n: number) => WEEKDAYS.find((w) => w.value === n)?.label ?? "";
  const isRun = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  if (isRun && nums.length > 2) return label(nums[0]) + "–" + label(nums[nums.length - 1]);
  return nums.map(label).join(" ");
}

const WEEKDAYS: { value: number; label: string }[] = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

const timeInputClass =
  "rounded-lg bg-surface-container-high border border-outline-variant px-4 py-2.5 text-on-surface outline-none focus:border-primary text-xs";

function formatDate(date: Date | string) {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return "-";
    const [y, m, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" })
      .format(d)
      .split("-")
      .map(Number);
    // ICU prints September as "Sept" (DEV-184).
    return `${String(day).padStart(2, "0")} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
  } catch {
    return "-";
  }
}

interface AdminFacilitiesManagerProps {
  facilities: any[];
  allProperties: any[];
  activeProperty?: any;
  existingTypes: string[];
  /** Open tickets, keyed by facility name — see the note in the page. */
  openByFacility?: Record<string, number>;
}

export default function AdminFacilitiesManager({
  facilities,
  allProperties,
  activeProperty,
  existingTypes,
  openByFacility = {},
}: AdminFacilitiesManagerProps) {
  const [isPending, startTransition] = useTransition();
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  /*
   * Facility photos are Firebase URLs. When a file is deleted from the bucket
   * the card's background wash renders nothing and the header goes flat, with
   * no sign that anything is wrong. The URLs that have failed are remembered
   * so the wash falls back to the same default an empty facility gets. A Set
   * of URLs rather than a flag per card, so repointing a facility at a
   * working photo recovers by itself (DEV-257).
   */
  const [brokenPhotos, setBrokenPhotos] = useState<Set<string>>(new Set());
  const markBroken = (url?: string | null) => {
    if (!url) return;
    setBrokenPhotos((prev) => (prev.has(url) ? prev : new Set(prev).add(url)));
  };
  const washSrcFor = (f: { image_url?: string | null }) =>
    f.image_url && !brokenPhotos.has(f.image_url) ? f.image_url : DEFAULT_FACILITY_COVER;

  // Filter States
  /*
   * Two views of the same facilities (DEV-267). The schedule is the default,
   * because the question this page is opened with is "what is overdue" and a
   * card grid cannot be read down a column. The cards keep the photographs,
   * so they stay.
   */
  const [view, setView] = useState<"schedule" | "cards">("schedule");
  const [serviceChip, setServiceChip] = useState<"all" | "overdue" | "soon" | "never">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [bookableFilter, setBookableFilter] = useState("ALL");

  // The edit form used to be a <details> accordion INSIDE the card. Opening it
  // grew that one card, and because the cards sit in a grid row, every card
  // beside it stretched to match. Editing one facility resized the whole row.
  // It is a modal now, so the grid never moves.
  const [editingFacility, setEditingFacility] = useState<any | null>(null);
  /** Facility whose maintenance visit is being logged. */
  const [loggingFacility, setLoggingFacility] = useState<any | null>(null);
  const [logState, logAction, isLogging] = useActionState(logMaintenanceAction, null);

  /*
   * Scheduling is a separate action from recording (DEV-288). Setting the
   * next-due date used to run through logMaintenanceAction, which demands a
   * date done and a description and writes a history row — so putting a
   * first service in the diary meant inventing one that had happened.
   */
  const [scheduleState, scheduleAction, isScheduling] = useActionState(
    scheduleNextServiceAction,
    null
  );

  /** Facility whose temporary closure is being set (DEV-289). */
  const [closingFacility, setClosingFacility] = useState<any | null>(null);
  const [closureState, closureFormAction, isClosing] = useActionState(
    setFacilityClosureAction,
    null
  );

  useEffect(() => {
    if (closureState?.success) {
      setClosingFacility(null);
      showToast(closureState.message, "success");
    }
  }, [closureState]);

  useEffect(() => {
    if (logState?.success) {
      setLoggingFacility(null);
      showToast(logState.message, "success");
    }
  }, [logState]);

  useEffect(() => {
    if (scheduleState?.success) {
      setLoggingFacility(null);
      showToast(scheduleState.message, "success");
    }
  }, [scheduleState]);

  // Maintenance Date Filter States (Similar to Billing date filter)
  const [dateFilterShortcut, setDateFilterShortcut] = useState<"ALL" | "OVERDUE" | "30" | "60" | "90" | "CUSTOM">("ALL");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [isDatePopoverOpen, setIsDatePopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  // Click outside to close date popover
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsDatePopoverOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const showToast = (message: string, type: "success" | "error") => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 5000);
  };

  /** Set by <CloseBridge /> once the Add Facility dialog has mounted. */
  const closeAddForm = useRef<() => void>(() => {});

  const handleAddSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const formEl = e.currentTarget;

    startTransition(async () => {
      const res = await addFacilityAction(formData);
      if (res?.error) {
        showToast(res.error, "error");
      } else if (res?.success) {
        formEl.reset();
        // Close first, so the toast is not drawn behind the open dialog.
        closeAddForm.current();
        showToast(res.message, "success");
      }
    });
  };

  const handleEditSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const facilityId = String(formData.get("facility_id") || "");
    setUpdatingId(facilityId);

    startTransition(async () => {
      try {
        const res = await editFacilityAction(formData);
        if (res?.error) {
          showToast(res.error, "error");
        } else if (res?.success) {
          showToast(res.message, "success");
          setEditingFacility(null);
        }
      } finally {
        setUpdatingId(null);
      }
    });
  };

  const handleToggleMaintenance = (facilityId: string, currentStatus: string) => {
    setUpdatingId(facilityId);
    startTransition(async () => {
      try {
        const res = await toggleMaintenanceAction(facilityId, currentStatus);
        if (res?.error) {
          showToast(res.error, "error");
        } else if (res?.success) {
          showToast(res.message, "success");
        }
      } finally {
        setUpdatingId(null);
      }
    });
  };

  const handleDelete = (facilityId: string, facilityName: string) => {
    if (!confirm(`Are you sure you want to delete "${facilityName}"? This action cannot be undone.`)) return;

    setDeletingId(facilityId);
    startTransition(async () => {
      try {
        const res = await deleteFacilityAction(facilityId);
        if (res?.error) {
          showToast(res.error, "error");
        } else if (res?.success) {
          showToast(res.message, "success");
        }
      } finally {
        setDeletingId(null);
      }
    });
  };

  // Filter Computation
  const filteredFacilities = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return facilities.filter((f) => {
      // 1. Search Query
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchName = f.facility_name?.toLowerCase().includes(query);
        const matchType = f.facility_type?.toLowerCase().includes(query);
        const matchProp = f.property?.property_name?.toLowerCase().includes(query);
        if (!matchName && !matchType && !matchProp) return false;
      }

      // 3. Facility Type Filter
      if (typeFilter !== "ALL" && f.facility_type !== typeFilter) {
        return false;
      }

      // 4. Status Filter
      if (statusFilter === "AVAILABLE" && f.facility_status === "Maintenance") {
        return false;
      }
      if (statusFilter === "MAINTENANCE" && f.facility_status !== "Maintenance") {
        return false;
      }

      // 5. Bookable Status Filter
      if (bookableFilter === "BOOKABLE" && !f.is_bookable) {
        return false;
      }
      if (bookableFilter === "NON_BOOKABLE" && f.is_bookable) {
        return false;
      }

      // 6. Maintenance Date Range Filter
      if (dateFilterShortcut !== "ALL") {
        if (!f.next_maintenance_date) return false;

        const maintDate = new Date(f.next_maintenance_date);
        if (isNaN(maintDate.getTime())) return false;
        maintDate.setHours(0, 0, 0, 0);

        if (dateFilterShortcut === "OVERDUE") {
          if (maintDate >= today) return false;
        } else if (dateFilterShortcut === "30") {
          const maxDate = new Date(today);
          maxDate.setDate(maxDate.getDate() + 30);
          if (maintDate < today || maintDate > maxDate) return false;
        } else if (dateFilterShortcut === "60") {
          const maxDate = new Date(today);
          maxDate.setDate(maxDate.getDate() + 60);
          if (maintDate < today || maintDate > maxDate) return false;
        } else if (dateFilterShortcut === "90") {
          const maxDate = new Date(today);
          maxDate.setDate(maxDate.getDate() + 90);
          if (maintDate < today || maintDate > maxDate) return false;
        } else if (dateFilterShortcut === "CUSTOM") {
          if (customStartDate) {
            const startD = new Date(customStartDate);
            startD.setHours(0, 0, 0, 0);
            if (maintDate < startD) return false;
          }
          if (customEndDate) {
            const endD = new Date(customEndDate);
            endD.setHours(23, 59, 59, 999);
            if (maintDate > endD) return false;
          }
        }
      }

      return true;
    });
  }, [facilities, searchQuery, typeFilter, statusFilter, bookableFilter, dateFilterShortcut, customStartDate, customEndDate]);

  const isFilterActive =
    searchQuery.trim() !== "" ||
    typeFilter !== "ALL" ||
    statusFilter !== "ALL" ||
    bookableFilter !== "ALL" ||
    dateFilterShortcut !== "ALL";

  const resetFilters = () => {
    setSearchQuery("");
    setTypeFilter("ALL");
    setStatusFilter("ALL");
    setBookableFilter("ALL");
    setDateFilterShortcut("ALL");
    setCustomStartDate("");
    setCustomEndDate("");
  };

  /** Days a scheduled maintenance date is past due, or 0 if it is not. */
  const daysOverdue = (value: any): number => {
    if (!value) return 0;
    const d = new Date(value);
    if (isNaN(d.getTime())) return 0;
    d.setHours(0, 0, 0, 0);
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    const diff = Math.floor((t.getTime() - d.getTime()) / 86_400_000);
    return diff > 0 ? diff : 0;
  };

  const overdueCount = facilities.filter((f) => daysOverdue(f.next_maintenance_date) > 0).length;

  const getDateFilterLabel = () => {
    switch (dateFilterShortcut) {
      case "OVERDUE":
        return "Overdue";
      case "30":
        return "Next 30 days";
      case "60":
        return "Next 60 days";
      case "90":
        return "Next 90 days";
      case "CUSTOM":
        return customStartDate || customEndDate
          ? `${customStartDate || "Start"} to ${customEndDate || "End"}`
          : "Custom range";
      default:
        return "Maintenance Date: All";
    }
  };

  /* The schedule's own rows, and the chip that narrows them. */
  const toRow = (f: any): ServiceRow => {
    const last = f.maintenance?.[0] ?? null;
    return {
      facility_id: f.facility_id,
      facility_name: f.facility_name,
      facility_type: f.facility_type ?? null,
      facility_status: f.facility_status ?? null,
      is_bookable: !!f.is_bookable,
      image_url: f.image_url ?? null,
      open_time: f.open_time ?? "-",
      close_time: f.close_time ?? "-",
      next_maintenance_date: f.next_maintenance_date ?? null,
      lastServicedOn: last?.performed_on ?? null,
      lastServicedBy: last?.performed_by ?? last?.creator?.user_name ?? null,
      openTickets: openByFacility[f.facility_name] ?? 0,
    };
  };

  const allRows: ServiceRow[] = facilities.map(toRow);

  const serviceRows: ServiceRow[] = filteredFacilities
    .map(toRow)
    .filter((r) => {
      if (serviceChip === "all") return true;
      if (serviceChip === "never") return !r.lastServicedOn;
      return serviceState(r) === (serviceChip === "overdue" ? "overdue" : "soon");
    })
    .sort((a, b) => {
      // Overdue first, then soonest due. A facility with no date goes last:
      // it is not late, it is simply unplanned.
      const rank = (r: ServiceRow) =>
        !r.next_maintenance_date ? 2 : serviceState(r) === "overdue" ? 0 : 1;
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (!a.next_maintenance_date) return 0;
      if (!b.next_maintenance_date) return -1;
      return +new Date(a.next_maintenance_date) - +new Date(b.next_maintenance_date);
    });

  const serviceChips = [
    { key: "all" as const, label: "All", dot: "bg-slate-300", n: allRows.length },
    {
      key: "overdue" as const,
      label: "Overdue for service",
      dot: "bg-rose-400",
      n: allRows.filter((r) => serviceState(r) === "overdue").length,
    },
    {
      key: "soon" as const,
      label: "Due within 30 days",
      dot: "bg-amber-400",
      n: allRows.filter((r) => serviceState(r) === "soon").length,
    },
    {
      key: "never" as const,
      label: "Never serviced",
      dot: "bg-sky-400",
      n: allRows.filter((r) => !r.lastServicedOn).length,
    },
  ];

  const overdueRows = allRows
    .filter((r) => serviceState(r) === "overdue")
    .sort((a, b) => +new Date(a.next_maintenance_date!) - +new Date(b.next_maintenance_date!));
  const worstOverdue = overdueRows[0];
  const worstOverdueDays = worstOverdue
    ? Math.abs(
        Math.round(
          (new Date(worstOverdue.next_maintenance_date!).setHours(0, 0, 0, 0) -
            new Date().setHours(0, 0, 0, 0)) /
            86_400_000
        )
      )
    : 0;

  return (
    <div className="space-y-6">
      {/* Overdue service is the thing this page exists to surface. */}
      {worstOverdue && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/[0.07] px-4 py-3">
          <span className="material-symbols-outlined shrink-0 text-[20px] text-rose-300">error</span>
          <p className="min-w-[320px] flex-[999_1_320px] text-sm leading-relaxed">
            <span className="font-bold text-rose-200">
              {worstOverdue.facility_name} is {worstOverdueDays} days overdue for service
            </span>
            <span className="text-on-surface-variant">
              {worstOverdue.openTickets > 0
                ? ` and carries ${worstOverdue.openTickets} open ticket${
                    worstOverdue.openTickets === 1 ? "" : "s"
                  }.`
                : "."}
              {overdueRows.length > 1
                ? ` ${overdueRows.length - 1} other ${
                    overdueRows.length - 1 === 1 ? "facility is" : "facilities are"
                  } overdue.`
                : ""}
            </span>
          </p>
          <button
            type="button"
            onClick={() => {
              setView("schedule");
              setServiceChip("overdue");
            }}
            className="pressable inline-flex h-10 items-center rounded-xl bg-rose-400 px-4 text-sm font-bold text-[#2a0710] transition-colors hover:bg-rose-300"
          >
            Show the overdue
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Filter by service state" className="flex flex-wrap gap-2">
          {serviceChips.map((c) => {
            const on = serviceChip === c.key;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => setServiceChip(c.key)}
                className={`pressable inline-flex h-10 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors ${
                  on
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-outline-variant/60 bg-surface-container text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${c.dot}`} />
                {c.label}
                <span
                  className={`rounded-full px-2 py-px text-[11px] font-bold tabular-nums ${
                    on ? "bg-primary/25 text-primary" : "bg-surface-container-high text-on-surface-variant"
                  }`}
                >
                  {c.n}
                </span>
              </button>
            );
          })}
        </nav>

        <div
          role="group"
          aria-label="How to show the facilities"
          className="ml-auto flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container p-1"
        >
          {([
            { key: "schedule" as const, label: "Schedule", icon: "format_list_bulleted" },
            { key: "cards" as const, label: "Cards", icon: "grid_view" },
          ]).map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              onClick={() => setView(v.key)}
              className={`pressable inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                view === v.key ? "bg-primary/15 text-primary" : "text-on-surface-variant hover:text-white"
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">{v.icon}</span>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {/* Toast Notification Banner */}
      {toast && (
        <div
          className={`p-4 rounded-xl border shadow-xl flex items-center justify-between transition-all animate-in fade-in slide-in-from-top-3 ${
            toast.type === "success"
              ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
              : "bg-rose-500/20 text-rose-300 border-rose-500/40"
          }`}
        >
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-[22px]">
              {toast.type === "success" ? "check_circle" : "error"}
            </span>
            <span className="text-xs font-semibold">{toast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-on-surface-variant hover:text-on-surface p-1"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
      )}

      {/* Expandable Form: Add Facility */}
      <ExpandableForm title="Add Facility" buttonLabel="New Facility">
        <CloseBridge
          onReady={(close) => {
            closeAddForm.current = close;
          }}
        />
        <form onSubmit={handleAddSubmit} className="grid gap-4 md:grid-cols-2">
          {/* Target Property */}
          {activeProperty ? (
            <div className="md:col-span-2 p-3 rounded-xl bg-primary/10 border border-primary/30 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-[20px]">domain</span>
                <span className="text-xs text-on-surface">
                  Target Property: <strong className="text-primary font-bold">{activeProperty.property_name}</strong>
                </span>
              </div>
              <span className="text-[11px] text-on-surface-variant font-medium bg-surface-container-high px-2 py-0.5 rounded">
                Auto-preset from active top bar selection
              </span>
              <input type="hidden" name="property_id" value={activeProperty.property_id} />
            </div>
          ) : (
            <select
              name="property_id"
              required
              defaultValue={allProperties[0]?.property_id || ""}
              className="rounded-lg bg-surface-container-high border border-outline-variant px-4 py-2.5 text-on-surface outline-none focus:border-primary text-sm"
            >
              {allProperties.map((p) => (
                <option key={p.property_id} value={p.property_id}>
                  {p.property_name}
                </option>
              ))}
            </select>
          )}

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-on-surface-variant">
              Facility Name <span className="text-rose-400">*</span>
            </label>
            <input
              name="facility_name"
              placeholder="e.g. Olympic Pool / Gym Level 3"
              required
              className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-4 py-2.5 text-on-surface placeholder:text-on-surface-variant outline-none focus:border-primary text-sm"
            />
          </div>

          <FacilityPhotoField />

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-on-surface-variant">
              Facility Type (Type or Select) <span className="text-rose-400">*</span>
            </label>
            <FacilityTypeCombobox
              name="facility_type"
              defaultValue=""
              existingTypes={existingTypes}
              required
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-on-surface-variant">
              Capacity <span className="font-normal text-on-surface-variant">— leave blank for no limit</span>
            </label>
            <input
              name="max_capacity"
              type="number"
              min="1"
              placeholder="e.g. 20 pax"
              className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-4 py-2.5 text-on-surface placeholder:text-on-surface-variant outline-none focus:border-primary text-sm"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-on-surface-variant">
              Max Booking Hours (Optional)
            </label>
            <input
              name="max_booking_hours"
              type="number"
              min="1"
              placeholder="Unlimited (Optional)"
              className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-4 py-2.5 text-on-surface placeholder:text-on-surface-variant outline-none focus:border-primary text-sm"
            />
          </div>

          {/* Maintenance Decision & Date */}
          <div className="md:col-span-2 p-3 rounded-xl bg-surface-container-low border border-outline-variant/40 grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                name="is_under_maintenance"
                className="w-4 h-4 accent-amber-500 rounded"
              />
              <span className="font-semibold text-xs text-amber-300 flex items-center gap-1">
                <span className="material-symbols-outlined text-[18px]">engineering</span>
                Currently Under Maintenance?
              </span>
            </label>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-on-surface-variant block">
                Next Maintenance Date (Optional)
              </label>
              <input
                type="date"
                name="next_maintenance_date"
                className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-3 py-1.5 text-on-surface outline-none focus:border-primary text-xs font-mono"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 md:col-span-2 text-on-surface cursor-pointer">
            <input
              type="checkbox"
              name="is_bookable"
              defaultChecked
              className="w-4 h-4 accent-[var(--color-primary)]"
            />
            <span className="font-label-md text-label-md">
              Residents can book this facility
            </span>
          </label>

          <div className="md:col-span-2">
            <span className="font-label-sm text-label-sm text-on-surface-variant">
              Open on (Monday-first)
            </span>
            <div className="flex flex-wrap gap-3 mt-2">
              {WEEKDAYS.map((d) => (
                <label
                  key={d.value}
                  className="flex items-center gap-1.5 text-on-surface cursor-pointer"
                >
                  <input
                    type="checkbox"
                    name="operation_days"
                    value={d.value}
                    defaultChecked
                    className="w-4 h-4 accent-[var(--color-primary)]"
                  />
                  <span className="font-label-md text-label-md">{d.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <span className="font-label-sm text-label-sm text-on-surface-variant">
              Opens at
            </span>
            <input
              type="time"
              name="open_time"
              defaultValue="08:00"
              step={300}
              className={timeInputClass}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="font-label-sm text-label-sm text-on-surface-variant">
              Closes at
            </span>
            <input
              type="time"
              name="close_time"
              defaultValue="22:00"
              step={300}
              className={timeInputClass}
            />
          </div>

          <button
            type="submit"
            disabled={isPending}
            className="btn-primary px-6 py-2.5 font-label-md text-label-md flex items-center justify-center gap-2 transition-all md:col-span-2 disabled:opacity-50"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
              {isPending ? "progress_activity" : "add"}
            </span>
            {isPending ? "Adding Facility..." : "Add Facility"}
          </button>
        </form>
      </ExpandableForm>

      {/* Requirement 2: Filter Options Bar */}
      <div className="glass-card rounded-2xl p-4 border border-outline-variant/40 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-title-md text-title-md text-on-surface font-bold flex items-center gap-2">
            <span className="material-symbols-outlined text-primary text-[20px]">filter_list</span>
            Filters
          </h3>

          {isFilterActive && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-xs text-rose-300 hover:text-rose-200 flex items-center gap-1 font-semibold transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">restart_alt</span>
              Clear filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* Keyword Search */}
          <div className="relative">
            <span className="material-symbols-outlined absolute left-3 top-2.5 text-on-surface-variant text-[18px]">
              search
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search facility name..."
              className="w-full rounded-xl bg-surface-container-high border border-outline-variant pl-9 pr-3 py-2 text-xs text-on-surface placeholder:text-on-surface-variant outline-none focus:border-primary"
            />
          </div>

          {/* Type Filter */}
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="w-full rounded-xl bg-surface-container-high border border-outline-variant px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
          >
            <option value="ALL">All types</option>
            {existingTypes.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          {/* Status Filter */}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full rounded-xl bg-surface-container-high border border-outline-variant px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
          >
            <option value="ALL">Open and closed</option>
            <option value="AVAILABLE">Open only</option>
            <option value="MAINTENANCE">Closed for maintenance</option>
          </select>

          {/* Bookable Rule Filter */}
          <select
            value={bookableFilter}
            onChange={(e) => setBookableFilter(e.target.value)}
            className="w-full rounded-xl bg-surface-container-high border border-outline-variant px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
          >
            <option value="ALL">All booking rules</option>
            <option value="BOOKABLE">Residents can book</option>
            <option value="NON_BOOKABLE">Not bookable (lifts, corridors)</option>
          </select>
        </div>

        {/* Next-maintenance-due range filter */}
        <div ref={popoverRef} className="relative border-t border-outline-variant/30 pt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-on-surface-variant font-medium">
              Next maintenance due:
            </span>
            <button
              type="button"
              onClick={() => setIsDatePopoverOpen((prev) => !prev)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-all pressable ${
                dateFilterShortcut !== "ALL"
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/50 shadow-[0_0_12px_rgba(245,158,11,0.3)]"
                  : "bg-surface-container-high text-on-surface border-outline-variant hover:border-primary/50"
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">calendar_month</span>
              <span>{getDateFilterLabel()}</span>
              <span className="material-symbols-outlined text-[16px]">
                {isDatePopoverOpen ? "arrow_drop_up" : "arrow_drop_down"}
              </span>
            </button>
          </div>

          {/* Active Results Counter */}
          <div className="text-xs text-on-surface-variant">
            Showing <strong className="text-primary font-bold">{filteredFacilities.length}</strong> of {facilities.length} facilities in this property
            {overdueCount > 0 && (
              <>
                {" · "}
                <button
                  type="button"
                  onClick={() => setDateFilterShortcut("OVERDUE")}
                  className="font-semibold text-rose-300 underline-offset-2 hover:underline"
                >
                  {overdueCount} overdue
                </button>
              </>
            )}
          </div>

          {/* Date Filter Popover Panel */}
          {isDatePopoverOpen && (
            <div className="absolute left-0 top-full mt-2 w-80 rounded-2xl bg-surface-container-high border border-outline-variant/80 shadow-2xl z-[120] p-4 space-y-4 backdrop-blur-md">
              <div className="flex items-center justify-between border-b border-outline-variant/30 pb-2">
                <h4 className="flex items-center gap-1.5 text-xs font-bold text-on-surface">
                  <span className="material-symbols-outlined text-amber-400 text-[18px]">build</span>
                  Next maintenance due
                </h4>
                <button
                  type="button"
                  onClick={() => setIsDatePopoverOpen(false)}
                  className="text-on-surface-variant hover:text-on-surface p-0.5"
                >
                  <span className="material-symbols-outlined text-[16px]">close</span>
                </button>
              </div>

              {/* Quick Shortcuts */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-on-surface-variant">Quick ranges</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: "ALL", label: "All Dates" },
                    { id: "OVERDUE", label: "Overdue" },
                    { id: "30", label: "Next 30 days" },
                    { id: "60", label: "Next 60 days" },
                    { id: "90", label: "Next 90 days" },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setDateFilterShortcut(s.id as any);
                        if (s.id !== "CUSTOM") setIsDatePopoverOpen(false);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors text-left ${
                        dateFilterShortcut === s.id
                          ? "bg-amber-500 text-black font-bold"
                          : "bg-surface-container-highest text-on-surface hover:bg-primary/20"
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Period Input */}
              <div className="space-y-2 border-t border-outline-variant/30 pt-3">
                <button
                  type="button"
                  onClick={() => setDateFilterShortcut("CUSTOM")}
                  className={`w-full px-3 py-1.5 rounded-lg text-xs font-medium transition-colors text-left ${
                    dateFilterShortcut === "CUSTOM"
                      ? "bg-amber-500 text-black font-bold"
                      : "bg-surface-container-highest text-on-surface hover:bg-primary/20"
                  }`}
                >
                  Custom period
                </button>

                {dateFilterShortcut === "CUSTOM" && (
                  <div className="space-y-2 pt-1">
                    <div className="space-y-1">
                      <span className="text-[10px] text-on-surface-variant">Start date</span>
                      <input
                        type="date"
                        value={customStartDate}
                        onChange={(e) => setCustomStartDate(e.target.value)}
                        className="w-full rounded-lg bg-surface-container border border-outline-variant px-2.5 py-1.5 text-xs text-on-surface outline-none focus:border-primary font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10px] text-on-surface-variant">End date</span>
                      <input
                        type="date"
                        value={customEndDate}
                        onChange={(e) => setCustomEndDate(e.target.value)}
                        className="w-full rounded-lg bg-surface-container border border-outline-variant px-2.5 py-1.5 text-xs text-on-surface outline-none focus:border-primary font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Service and bookings in one table — see FacilityServiceTable. */}
      {view === "schedule" && (
        <FacilityServiceTable
          rows={serviceRows}
          onEdit={(id) => {
            const f = facilities.find((x: any) => x.facility_id === id);
            if (f) setEditingFacility(f);
          }}
          onLogService={(id) => {
            const f = facilities.find((x: any) => x.facility_id === id);
            if (f) setLoggingFacility(f);
          }}
        />
      )}

      {/* Facilities Cards Grid */}
      <div
        className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-gutter ${
          view === "schedule" ? "hidden" : ""
        }`}
      >
        {filteredFacilities.length === 0 && (
          <div className="col-span-full p-8 text-center text-on-surface-variant glass-card rounded-2xl border border-dashed border-outline-variant/40 space-y-2">
            <span className="material-symbols-outlined text-[36px] opacity-40">filter_alt_off</span>
            <p className="font-body-md text-body-md">No facilities found matching your selected filters.</p>
            {isFilterActive && (
              <button
                type="button"
                onClick={resetFilters}
                className="btn-secondary px-4 py-1.5 text-xs font-semibold mt-2"
              >
                Clear All Filters
              </button>
            )}
          </div>
        )}

        {filteredFacilities.map((f) => {
          const isMaintenance = f?.facility_status === "Maintenance";
          const propertyName = f?.property?.property_name || "General Property";
          // Parsed, not split: the card read "—" over the four facilities that
          // store day names, and the edit form opened with every day unticked,
          // so saving without touching them would have closed the facility.
          const opDaysList = parseOperationDays(f?.operation_days).map(String);
          const totalBookingsCount = f?._count?.bookings ?? 0;
          const isDeletingThis = deletingId === f.facility_id;
          const isUpdatingThis = updatingId === f.facility_id;

          return (
            <div
              key={f.facility_id}
              className={`group relative flex flex-col overflow-hidden rounded-xl border bg-surface-container transition-colors ${
                isMaintenance ? "border-amber-500/40" : "border-outline-variant/50 hover:border-primary/40"
              }`}
            >
              {/*
                The facility's photo as a background wash over the top of the
                card, same treatment as the booking cards (DEV-216): 30%
                opacity, masked so it is gone by the rule above the servicing
                block — the line directly before "Close for maintenance".
                It was a full-strength 128px banner with a dark scrim on top.
              */}
              {/* The wash now runs on every card, the default included
                  (DEV-257). It used to be drawn only when a photo existed, so
                  a grid of twelve facilities had two different card textures
                  and the ones without a photo looked unfinished rather than
                  simply unphotographed. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={washSrcFor(f)}
                alt=""
                aria-hidden="true"
                loading="lazy"
                onError={() => markBroken(f.image_url)}
                className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover opacity-30 transition-transform duration-500 group-hover:scale-105"
                style={{
                  maskImage: "linear-gradient(to bottom, #000 0%, #000 22%, transparent 62%)",
                  WebkitMaskImage: "linear-gradient(to bottom, #000 0%, #000 22%, transparent 62%)",
                }}
              />

              {/* The sharp top-left thumbnail is gone (user, 2026-11-24):
                  "Remove the thumbnail at left top for facilities". The 30%
                  wash above stays — that was agreed separately — so the card
                  still carries the photo, just without the inset tile sitting
                  on top of it. The header no longer reserves room for it. */}

              <div className="relative flex min-h-[116px] shrink-0 items-end p-3 pt-10">
                <div className="flex w-full items-end justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h4 className="text-base font-bold leading-tight text-white" title={f.facility_name}>
                      {f.facility_name || "Unnamed facility"}
                    </h4>
                    <p className="mt-0.5 truncate text-[11px] text-on-surface-variant">
                      {f.facility_type || "General"} · {propertyName}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      isMaintenance
                        ? "border-amber-500/40 bg-amber-500/20 text-amber-200"
                        : f.is_bookable
                        ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200"
                        : "border-outline-variant bg-surface-container-highest text-on-surface-variant"
                    }`}
                    title={
                      isMaintenance
                        ? "Closed for maintenance"
                        : f.is_bookable
                        ? "Residents can book this"
                        : "Not bookable - listed for maintenance tracking"
                    }
                  >
                    {isMaintenance ? "Closed" : f.is_bookable ? "Bookable" : "Not bookable"}
                  </span>
                </div>
              </div>

              <div className="relative flex flex-1 flex-col gap-3 p-4">
                {isMaintenance && (
                  <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-300">
                    <span className="material-symbols-outlined text-[15px] leading-none">engineering</span>
                    Closed for maintenance
                  </div>
                )}

                {/* Temporarily closed, with its window and its reason (DEV-289). */}
                {hasClosure(f) && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <span className="material-symbols-outlined text-[15px] leading-none">
                        event_busy
                      </span>
                      Temporarily closed
                    </span>
                    <span className="mt-0.5 block font-mono text-[10.5px] text-amber-100/90">
                      {closureLabel(f)}
                    </span>
                    {f.closure_reason && (
                      <span className="mt-0.5 block text-amber-200/80">{f.closure_reason}</span>
                    )}
                  </div>
                )}

                {/* The booking rules as chips. They were six label-on-the-left,
                    value-on-the-right rows - a form printout, not a card. */}
                {f.is_bookable ? (
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant/50 bg-surface-container-high/60 px-2 py-1 text-on-surface">
                      <span className="material-symbols-outlined text-[14px] leading-none text-primary">schedule</span>
                      {f.open_time || "08:00"}–{f.close_time || "22:00"}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant/50 bg-surface-container-high/60 px-2 py-1 text-on-surface">
                      <span className="material-symbols-outlined text-[14px] leading-none text-primary">calendar_month</span>
                      {formatOpenDays(opDaysList)}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant/50 bg-surface-container-high/60 px-2 py-1 text-on-surface">
                      <span className="material-symbols-outlined text-[14px] leading-none text-primary">group</span>
                      {f.max_capacity ? `${f.max_capacity} pax` : "No limit"}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant/50 bg-surface-container-high/60 px-2 py-1 text-on-surface">
                      <span className="material-symbols-outlined text-[14px] leading-none text-primary">hourglass_top</span>
                      {f.max_booking_hours ? `${f.max_booking_hours} hrs max` : "No limit"}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant/50 bg-surface-container-high/60 px-2 py-1 text-on-surface-variant">
                      <span className="material-symbols-outlined text-[14px] leading-none">event</span>
                      <span className="tabular-nums text-on-surface">{totalBookingsCount}</span> booked
                    </span>
                  </div>
                ) : (
                  <p className="rounded-lg border border-outline-variant/40 bg-surface-container-high/40 px-2.5 py-2 text-[11px] text-on-surface-variant">
                    Residents cannot book this. It is listed so its maintenance can be scheduled and tracked.
                  </p>
                )}

                {/* Servicing, at the foot of the card where the eye ends up. */}
                <div className="mt-auto space-y-1.5 border-t border-outline-variant/30 pt-2.5 text-[11px]">
                  {(f.maintenance?.length ?? 0) > 0 && (
                    <div className="flex items-center justify-between gap-3 text-on-surface-variant">
                      <span className="flex items-center gap-1 font-semibold">
                        <span className="material-symbols-outlined text-[14px] leading-none">history</span>
                        Last serviced
                      </span>
                      <span className="tabular-nums">{formatDate(f.maintenance[0].performed_on)}</span>
                    </div>
                  )}

                  {f.next_maintenance_date &&
                    (() => {
                      const late = daysOverdue(f.next_maintenance_date);
                      return (
                        <div
                          className={`flex items-center justify-between gap-3 ${late > 0 ? "text-rose-300" : "text-amber-300"}`}
                        >
                          <span className="flex items-center gap-1 font-semibold">
                            <span className="material-symbols-outlined text-[14px] leading-none">
                              {late > 0 ? "error" : "build"}
                            </span>
                            {late > 0 ? "Maintenance overdue" : "Next maintenance"}
                          </span>
                          <span className="text-right">
                            <span className="block font-bold tabular-nums">{formatDate(f.next_maintenance_date)}</span>
                            {late > 0 && (
                              <span className="block text-[10px] font-semibold">
                                {late} day{late === 1 ? "" : "s"} late
                              </span>
                            )}
                          </span>
                        </div>
                      );
                    })()}
                </div>

              {/* Maintenance Toggle Button */}
              <button
                type="button"
                onClick={() => handleToggleMaintenance(f.facility_id, f.facility_status || "Available")}
                disabled={isPending || isUpdatingThis || isDeletingThis}
                title={
                  isMaintenance
                    ? "Put this facility back in service so residents can book it again."
                    : f.is_bookable
                    ? "Residents will not be able to book this until you reopen it."
                    : "Mark this space as closed while work is carried out."
                }
                className={`relative w-full mb-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all pressable border disabled:opacity-50 ${
                  isMaintenance
                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/30"
                    : "bg-amber-500/20 text-amber-300 border-amber-500/30 hover:bg-amber-500/30"
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">
                  {isUpdatingThis ? "progress_activity" : isMaintenance ? "check_circle" : "engineering"}
                </span>
                <span>
                  {isUpdatingThis
                    ? "Saving…"
                    : isMaintenance
                    ? "Reopen"
                    : "Close for maintenance"}
                </span>
              </button>

              {/* Edit Details Accordion */}
              <div className="relative mb-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setLoggingFacility(f)}
                  disabled={isPending || isUpdatingThis || isDeletingThis}
                  title="Service history, and record a completed service"
                  className={`pressable flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                    daysOverdue(f.next_maintenance_date) > 0
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                      : "border-outline-variant/60 bg-surface-container-high text-on-surface hover:text-white"
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px] leading-none">
                    handyman
                  </span>
                  Maintenance
                </button>
                <button
                  type="button"
                  onClick={() => setEditingFacility(f)}
                  disabled={isPending || isUpdatingThis || isDeletingThis}
                  className="pressable flex items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[16px] leading-none">edit</span>
                  Edit details
                </button>

                {/* Temporary closure (DEV-289) — bounded and explained, unlike
                    "Close for maintenance" below, which has no end date. */}
                <button
                  type="button"
                  onClick={() => setClosingFacility(f)}
                  disabled={isPending || isUpdatingThis || isDeletingThis}
                  title="Close this facility for a stretch of days"
                  className={`pressable col-span-2 flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                    hasClosure(f)
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                      : "border-outline-variant/60 bg-surface-container-high text-on-surface hover:text-white"
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px] leading-none">
                    event_busy
                  </span>
                  {hasClosure(f) ? "Change the closure" : "Close temporarily"}
                </button>
              </div>

              <form
                className="relative"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleDelete(f.facility_id, f.facility_name);
                }}
              >
                <button
                  type="submit"
                  disabled={isPending || isDeletingThis}
                  className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-red-500/20 text-red-400 font-medium hover:bg-red-500/30 transition-colors text-sm disabled:opacity-50 pressable"
                >
                  {isDeletingThis ? (
                    <span className="material-symbols-outlined animate-spin-slow text-[16px]">progress_activity</span>
                  ) : (
                    <span className="material-symbols-outlined text-[16px]">delete</span>
                  )}
                  {isDeletingThis ? "Deleting..." : "Delete"}
                </button>
              </form>
              </div>
            </div>
          );
        })}
      </div>

      {/* Edit facility - modal, not an in-card accordion (see state above). */}
      {editingFacility &&
        (() => {
          const ef = editingFacility;
          const editOpDays = parseOperationDays(ef.operation_days).map(String);
          const isSavingEdit = updatingId === ef.facility_id;
          return (
            <div
              className="animate-fade-in fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
              onClick={() => !isSavingEdit && setEditingFacility(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                onClick={(e) => e.stopPropagation()}
                className="flex dialog-h w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-outline-variant/80 bg-surface-container shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3 border-b border-outline-variant/40 bg-surface-container-high/40 px-6 py-4">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-bold text-white">Edit facility</h3>
                    <p className="truncate text-xs text-on-surface-variant">{ef.facility_name}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingFacility(null)}
                    disabled={isSavingEdit}
                    aria-label="Close"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-variant hover:text-white"
                  >
                    <span className="material-symbols-outlined text-[20px]">close</span>
                  </button>
                </div>

                <div className="overflow-y-auto px-6 py-5 text-xs">
<form onSubmit={handleEditSubmit} id="edit-facility-form" className="grid gap-4">
                  <input type="hidden" name="facility_id" value={ef.facility_id} />

                  <div className="space-y-1">
                    <span className="text-on-surface-variant font-medium">Facility name</span>
                    <input
                      type="text"
                      name="facility_name"
                      defaultValue={ef.facility_name}
                      required
                      className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-3 py-1.5 text-on-surface outline-none focus:border-primary text-sm"
                    />
                  </div>

                  <FacilityPhotoField key={ef.facility_id} defaultValue={ef.image_url} />

                  <div className="space-y-1">
                    <span className="text-on-surface-variant font-medium">Facility type</span>
                    <FacilityTypeCombobox
                      name="facility_type"
                      defaultValue={ef.facility_type}
                      existingTypes={existingTypes}
                      required
                    />
                  </div>

                  <div className="space-y-1">
                    <span className="text-on-surface-variant font-medium">
                      Capacity — blank means no limit
                    </span>
                    <input
                      type="number"
                      name="max_capacity"
                      min="1"
                      defaultValue={ef.max_capacity ?? ""}
                      placeholder="No limit"
                      className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-1.5 text-sm text-on-surface outline-none focus:border-primary"
                    />
                  </div>

                  <div className="space-y-1">
                    <span className="text-on-surface-variant font-medium">Next service due</span>
                    <p className="text-[11px] text-on-surface-variant/80">
                      Set the schedule here. Logging a service under Maintenance updates it too.
                    </p>
                    <input
                      type="date"
                      name="next_maintenance_date"
                      defaultValue={
                        ef.next_maintenance_date
                          ? new Date(ef.next_maintenance_date).toISOString().split("T")[0]
                          : ""
                      }
                      className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-3 py-1.5 text-on-surface outline-none focus:border-primary text-xs font-mono"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {WEEKDAYS.map((d) => (
                      <label
                        key={d.value}
                        className="flex items-center gap-1 text-on-surface cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          name="operation_days"
                          value={d.value}
                          defaultChecked={editOpDays.includes(String(d.value))}
                          className="w-3.5 h-3.5 accent-[var(--color-primary)]"
                        />
                        <span className="text-[11px]">{d.label}</span>
                      </label>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="time"
                      name="open_time"
                      defaultValue={ef.open_time || "08:00"}
                      step={300}
                      className={timeInputClass}
                    />
                    <input
                      type="time"
                      name="close_time"
                      defaultValue={ef.close_time || "22:00"}
                      step={300}
                      className={timeInputClass}
                    />
                  </div>

                  <div className="space-y-1">
                    <span className="text-on-surface-variant font-medium">
                      Longest booking — blank means no limit
                    </span>
                    <input
                      type="number"
                      name="max_booking_hours"
                      min="1"
                      defaultValue={ef.max_booking_hours ?? ""}
                      placeholder="No limit"
                      className="w-full rounded-lg bg-surface-container-high border border-outline-variant px-3 py-1.5 text-on-surface outline-none focus:border-primary text-sm"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-on-surface cursor-pointer">
                    <input
                      type="checkbox"
                      name="is_bookable"
                      defaultChecked={ef.is_bookable}
                      className="w-4 h-4 accent-[var(--color-primary)]"
                    />
                    <span>Bookable by residents</span>
                  </label>

                </form>

                </div>

                <div className="flex items-center justify-end gap-3 border-t border-outline-variant/40 bg-surface-container-high/40 px-6 py-4">
                  <button
                    type="button"
                    onClick={() => setEditingFacility(null)}
                    disabled={isSavingEdit}
                    className="pressable rounded-xl border border-outline-variant/60 bg-surface-container-high px-4 py-2 text-xs font-semibold text-on-surface-variant transition-colors hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    form="edit-facility-form"
                    disabled={isPending || isSavingEdit}
                    className="pressable flex items-center gap-2 rounded-xl bg-primary px-5 py-2 text-xs font-bold text-on-primary shadow-md transition-colors hover:bg-primary/90 disabled:opacity-50"
                  >
                    {isSavingEdit && (
                      <span className="material-symbols-outlined animate-spin-slow text-[16px] leading-none">
                        progress_activity
                      </span>
                    )}
                    {isSavingEdit ? "Saving…" : "Save changes"}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Log a completed service. Writes the visit AND rolls the next due date,
          so an overdue facility has a way to be cleared honestly. */}
      {/* Maintenance: the history and the form to add to it, in one place.
          Edit details is configuration - name, type, hours, capacity - and
          service records are operational, so they do not belong together. */}
      {/*
        Temporary closure (DEV-289). Its own dialog, not a section of the
        maintenance one: a closure can be "or any other reason" - a burst
        pipe, a private function, a police matter - and burying it under
        "Maintenance" would misname half its uses.
      */}
      {closingFacility &&
        (() => {
          const cf = closingFacility;
          const iso = (d: Date | string | null | undefined) =>
            d ? String(typeof d === "string" ? d : d.toISOString()).slice(0, 10) : "";
          return (
            <div
              className="animate-fade-in fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
              onClick={() => setClosingFacility(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                onClick={(e) => e.stopPropagation()}
                className="flex dialog-h w-full max-w-md flex-col overflow-hidden rounded-2xl border border-outline-variant/80 bg-surface-container shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3 border-b border-outline-variant/40 bg-surface-container-high/40 px-6 py-4">
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-white">Temporarily closed</h3>
                    <p className="truncate text-xs text-on-surface-variant">{cf.facility_name}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setClosingFacility(null)}
                    aria-label="Close"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-variant hover:text-white"
                  >
                    <span className="material-symbols-outlined text-[20px]">close</span>
                  </button>
                </div>

                <div className="overflow-y-auto px-6 py-5 text-xs">
                  <p className="rounded-xl border border-outline-variant/40 bg-surface-container-high/40 px-4 py-3 leading-relaxed text-on-surface-variant">
                    It stays on the list and keeps its bookings, but shows as closed and
                    refuses new ones in these hours. Leave both times empty to close the
                    whole day.
                  </p>

                  <form action={closureFormAction} className="mt-5 space-y-4">
                    <input type="hidden" name="facility_id" value={cf.facility_id} />

                    {closureState?.error && (
                      <p className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-300">
                        <span className="material-symbols-outlined text-[16px] leading-none">
                          error
                        </span>
                        {closureState.error}
                      </p>
                    )}

                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="font-semibold text-on-surface-variant">
                          First day closed
                        </span>
                        <input
                          type="date"
                          name="closed_from"
                          required
                          defaultValue={iso(cf.closed_from)}
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 font-mono text-sm text-on-surface outline-none focus:border-primary"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-on-surface-variant">
                          Last day closed
                        </span>
                        <input
                          type="date"
                          name="closed_until"
                          required
                          defaultValue={iso(cf.closed_until)}
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 font-mono text-sm text-on-surface outline-none focus:border-primary"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-on-surface-variant">Closed from</span>
                        <input
                          type="time"
                          name="closed_start_time"
                          defaultValue={cf.closed_start_time ?? ""}
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 font-mono text-sm text-on-surface outline-none focus:border-primary"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-on-surface-variant">Closed until</span>
                        <input
                          type="time"
                          name="closed_end_time"
                          defaultValue={cf.closed_end_time ?? ""}
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 font-mono text-sm text-on-surface outline-none focus:border-primary"
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-on-surface-variant">
                      Each day in the range, between these hours. Outside them it can still be
                      booked.
                    </p>

                    <label className="block space-y-1">
                      <span className="font-semibold text-on-surface-variant">
                        Reason &mdash; residents see this
                      </span>
                      <input
                        type="text"
                        name="closure_reason"
                        defaultValue={cf.closure_reason ?? ""}
                        placeholder="e.g. Court resurfacing"
                        className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 text-sm text-on-surface outline-none focus:border-primary"
                      />
                    </label>

                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant/40 pt-4">
                      {hasClosure(cf) && (
                        <button
                          type="submit"
                          name="clear"
                          value="true"
                          disabled={isClosing}
                          className="pressable mr-auto rounded-lg border border-outline-variant/60 bg-surface-container-high px-4 py-2 text-xs font-semibold text-on-surface transition-colors hover:text-white disabled:opacity-50"
                        >
                          Reopen it
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setClosingFacility(null)}
                        className="rounded-lg px-4 py-2 text-xs font-semibold text-on-surface-variant transition-colors hover:text-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isClosing}
                        className="pressable rounded-lg bg-primary px-4 py-2 text-xs font-bold text-on-primary shadow-md transition-colors hover:bg-primary/90 disabled:opacity-50"
                      >
                        {isClosing ? "Saving..." : "Close it"}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          );
        })()}

      {loggingFacility &&
        (() => {
          const lf = loggingFacility;
          const wasClosed = lf.facility_status === "Maintenance";
          // The Malaysian calendar day — the UTC one is yesterday before 8am (DEV-283).
          const todayIso = todayISOMY();
          const late = daysOverdue(lf.next_maintenance_date);
          const history = lf.maintenance ?? [];
          const lastDone = history[0] ?? null;
          return (
            <div
              className="animate-fade-in fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
              onClick={() => setLoggingFacility(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                onClick={(e) => e.stopPropagation()}
                className="flex dialog-h w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-outline-variant/80 bg-surface-container shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3 border-b border-outline-variant/40 bg-surface-container-high/40 px-6 py-4">
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-white">Maintenance</h3>
                    <p className="truncate text-xs text-on-surface-variant">{lf.facility_name}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLoggingFacility(null)}
                    aria-label="Close"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-variant hover:text-white"
                  >
                    <span className="material-symbols-outlined text-[20px]">close</span>
                  </button>
                </div>

                <div className="overflow-y-auto px-6 py-5 text-xs">
                  {/* Where this facility stands right now. */}
                  <div
                    className={`flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border px-4 py-3 ${
                      late > 0
                        ? "border-rose-500/30 bg-rose-500/10"
                        : "border-outline-variant/40 bg-surface-container-high/40"
                    }`}
                  >
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">
                        Last serviced
                      </span>
                      <span className="font-mono text-sm font-bold text-on-surface">
                        {lastDone ? formatDate(lastDone.performed_on) : "Never logged"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">Next due</span>
                      <span
                        className={`font-mono text-sm font-bold ${
                          late > 0 ? "text-rose-300" : "text-on-surface"
                        }`}
                      >
                        {lf.next_maintenance_date
                          ? formatDate(lf.next_maintenance_date)
                          : "Not scheduled"}
                      </span>
                      {late > 0 && (
                        <span className="block text-[10px] font-semibold text-rose-300">
                          {late} day{late === 1 ? "" : "s"} late
                        </span>
                      )}
                    </div>
                    {wasClosed && (
                      <span className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-300">
                        <span className="material-symbols-outlined text-[14px] leading-none">
                          engineering
                        </span>
                        Closed for maintenance
                      </span>
                    )}
                  </div>

                  {/*
                    Scheduling comes first, and stands alone (DEV-288).
                    Putting a date in the diary says nothing about work having
                    been done, so it must not require a service record — which
                    is what it used to, on a facility that had never been
                    serviced at all.
                  */}
                  <form
                    action={scheduleAction}
                    className="mt-5 space-y-3 border-t border-outline-variant/40 pt-5"
                  >
                    <div>
                      <h4 className="text-xs font-bold text-white">When is it next due?</h4>
                      <p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">
                        Just the date. Nothing needs to have been serviced before — the
                        facility cannot be booked on the day you pick.
                      </p>
                    </div>
                    <input type="hidden" name="facility_id" value={lf.facility_id} />

                    {scheduleState?.error && (
                      <p className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-300">
                        <span className="material-symbols-outlined text-[16px] leading-none">
                          error
                        </span>
                        {scheduleState.error}
                      </p>
                    )}

                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-[150px] flex-1 space-y-1">
                        <span className="font-semibold text-on-surface-variant">
                          Next service due
                        </span>
                        <input
                          type="date"
                          name="next_due"
                          defaultValue={
                            lf.next_maintenance_date
                              ? String(lf.next_maintenance_date).slice(0, 10)
                              : ""
                          }
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 text-on-surface outline-none focus:border-primary"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={isScheduling}
                        className="pressable inline-flex h-[38px] items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-on-primary shadow-md transition-colors hover:bg-primary/90 disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[16px]">event_upcoming</span>
                        {isScheduling ? "Saving…" : "Save the date"}
                      </button>
                    </div>
                    <p className="text-[11px] text-on-surface-variant">
                      Leave it empty and save to take it off the schedule.
                    </p>
                  </form>

                  {/* Record a service that has actually happened. */}
                  <form
                    id="log-maintenance-form"
                    action={logAction}
                    className="mt-5 space-y-4 border-t border-outline-variant/40 pt-5"
                  >
                    <div>
                      <h4 className="text-xs font-bold text-white">
                        Record a service that has been done
                      </h4>
                      <p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">
                        Only when work has actually happened. It goes on the facility&apos;s
                        history and in Reports.
                      </p>
                    </div>
                    <input type="hidden" name="facility_id" value={lf.facility_id} />

                    {logState?.error && (
                      <p className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-300">
                        <span className="material-symbols-outlined text-[16px] leading-none">
                          error
                        </span>
                        {logState.error}
                      </p>
                    )}

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-1">
                        <span className="font-semibold text-on-surface-variant">Date done</span>
                        <input
                          type="date"
                          name="performed_on"
                          required
                          max={todayIso}
                          defaultValue={todayIso}
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 font-mono text-sm text-on-surface outline-none focus:border-primary"
                        />
                      </div>
                      <div className="space-y-1">
                        {/* Distinguished from the scheduling block above, which
                            is the same column on the same row (DEV-288). Here it
                            is the follow-on from the visit being recorded. */}
                        <span className="font-semibold text-on-surface-variant">
                          And due again on
                        </span>
                        <input
                          type="date"
                          name="next_due"
                          className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 font-mono text-sm text-on-surface outline-none focus:border-primary"
                        />
                        <span className="block text-[11px] text-on-surface-variant">
                          Optional — replaces the date above.
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <span className="font-semibold text-on-surface-variant">What was done</span>
                      <textarea
                        name="description"
                        required
                        rows={3}
                        placeholder="e.g. Replaced pump filter and cleared the drain"
                        className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 text-sm text-on-surface outline-none placeholder:text-on-surface-variant/50 focus:border-primary"
                      />
                    </div>

                    <div className="space-y-1">
                      <span className="font-semibold text-on-surface-variant">
                        Who did it <span className="font-normal">— optional</span>
                      </span>
                      <input
                        type="text"
                        name="performed_by"
                        placeholder="In-house team, or the contractor's name"
                        className="w-full rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 text-sm text-on-surface outline-none placeholder:text-on-surface-variant/50 focus:border-primary"
                      />
                    </div>

                    {wasClosed && (
                      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-emerald-300">
                        <input
                          type="checkbox"
                          name="reopen"
                          defaultChecked
                          className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
                        />
                        <span>
                          Reopen this facility afterwards. Residents cannot book it while it
                          is closed.
                        </span>
                      </label>
                    )}
                  </form>

                  {/* Previous services */}
                  <div className="mt-6 border-t border-outline-variant/40 pt-5">
                    <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-white">
                      <span className="material-symbols-outlined text-[16px] leading-none text-on-surface-variant">
                        history
                      </span>
                      Previous services
                      {history.length > 0 && (
                        <span className="font-normal text-on-surface-variant">
                          ({history.length})
                        </span>
                      )}
                    </h4>

                    {history.length === 0 ? (
                      <p className="rounded-lg border border-outline-variant/40 bg-surface-container-high/40 px-3 py-3 text-[11px] text-on-surface-variant">
                        Nothing logged yet. Once you record a service it appears here, so the
                        next person can see when this was last looked at.
                      </p>
                    ) : (
                      <ol className="space-y-2">
                        {history.map((m: any) => (
                          <li
                            key={m.maintenance_id}
                            className="rounded-lg border border-outline-variant/40 bg-surface-container-high/40 px-3 py-2.5"
                          >
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="font-mono text-[11px] font-bold text-on-surface">
                                {formatDate(m.performed_on)}
                              </span>
                              {m.performed_by && (
                                <span className="truncate text-[11px] text-on-surface-variant">
                                  {m.performed_by}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-[11px] text-on-surface">{m.description}</p>
                            {m.logged_by && (
                              <p className="mt-1 text-[10px] text-on-surface-variant/70">
                                Logged by {m.logged_by}
                              </p>
                            )}
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 border-t border-outline-variant/40 bg-surface-container-high/40 px-6 py-4">
                  <button
                    type="button"
                    onClick={() => setLoggingFacility(null)}
                    disabled={isLogging}
                    className="pressable rounded-xl border border-outline-variant/60 bg-surface-container-high px-4 py-2 text-xs font-semibold text-on-surface-variant transition-colors hover:text-white"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    form="log-maintenance-form"
                    disabled={isLogging}
                    className="pressable flex items-center gap-2 rounded-xl bg-primary px-5 py-2 text-xs font-bold text-on-primary shadow-md transition-colors hover:bg-primary/90 disabled:opacity-50"
                  >
                    {isLogging && (
                      <span className="material-symbols-outlined animate-spin-slow text-[16px] leading-none">
                        progress_activity
                      </span>
                    )}
                    {isLogging ? "Saving…" : "Save record"}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
