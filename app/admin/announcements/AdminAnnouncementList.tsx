"use client";

import { useMemo, useState, useTransition } from "react";
import ScrollHint from "@/components/ui/ScrollHint";
import {
  announcementState,
  daysUntilExpiry,
} from "@/lib/announcement-status";
import Image from "next/image";
import CoverThumb, { DEFAULT_ANNOUNCEMENT_COVER } from "@/components/ui/CoverThumb";
import AdminAnnouncementForm from "./AdminAnnouncementForm";
import {
  deleteAnnouncement,
  togglePinAnnouncement,
  updateAnnouncementStatus,
} from "./actions";
import { dayMonth } from "@/lib/short-date";
import { rowOpenProps } from "@/components/admin/rowLink";

interface PropertyOption {
  property_id: string;
  property_name: string;
}

export interface AnnouncementRecord {
  announcement_id: string;
  property_id?: string | null;
  title: string;
  content: string;
  category: string;
  priority: string;
  status: string;
  is_pinned: boolean;
  target_audience: string;
  image_url?: string | null;
  attachment_url?: string | null;
  publish_date: Date | string;
  expiry_date: Date | string;
  created_at: Date | string;
  property?: {
    property_id: string;
    property_name: string;
    city?: string | null;
  } | null;
  author?: {
    user_id: string;
    user_name: string;
    user_email: string;
    role: string;
  } | null;
}

interface AdminAnnouncementListProps {
  announcements: AnnouncementRecord[];
  properties: PropertyOption[];
  defaultPropertyId?: string;
  /** Households with a running tenancy — the real audience (DEV-272). */
  households?: number;
  propertyName?: string | null;
}

const CATEGORY_MAP: Record<string, { label: string; icon: string; style: string }> = {
  Notice: { label: "General Notice", icon: "campaign", style: "bg-blue-500/10 text-blue-300 border-blue-500/30" },
  Maintenance: { label: "Maintenance", icon: "build", style: "bg-amber-500/10 text-amber-300 border-amber-500/30" },
  Emergency: { label: "Emergency Alert", icon: "warning", style: "bg-rose-500/15 text-rose-300 border-rose-500/40" },
  Security: { label: "Security", icon: "shield", style: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" },
  Event: { label: "Community Event", icon: "celebration", style: "bg-purple-500/10 text-purple-300 border-purple-500/30" },
  Billing: { label: "Billing / Admin", icon: "payments", style: "bg-cyan-500/10 text-cyan-300 border-cyan-500/30" },
};

export default function AdminAnnouncementList({
  announcements,
  properties,
  defaultPropertyId,
  households = 0,
  propertyName = null,
}: AdminAnnouncementListProps) {
  const [isPending, startTransition] = useTransition();
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  // Modals & Form State
  const [isCreating, setIsCreating] = useState(false);
  const [editingItem, setEditingItem] = useState<AnnouncementRecord | null>(null);
  const [previewItem, setPreviewItem] = useState<AnnouncementRecord | null>(null);
  /* Which card has its ⋯ menu open. The card itself is the edit gesture now,
     so pin, archive and delete moved behind one overflow button (DEV-302). */
  const [menuFor, setMenuFor] = useState<string | null>(null);

  // Filters State
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [propertyFilter, setPropertyFilter] = useState("ALL");
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");

  // KPI Calculations
  const stats = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    /*
     * "Total notices / all broadcasts logged" counted every notice ever
     * written, which nobody acts on, and "Live & active" was computed from
     * expiry alone - so a notice scheduled for next month counted as already
     * on the board.
     */
    const live = announcements.filter((a) => announcementState(a).value === "Live");
    const scheduled = announcements.filter(
      (a) => announcementState(a).value === "Scheduled"
    ).length;
    const urgent = live.filter((a) => a.priority === "Urgent").length;
    const endingSoon = announcements.filter((a) => {
      const d = daysUntilExpiry(a);
      return d !== null && d <= 3;
    }).length;

    return { live: live.length, scheduled, urgent, endingSoon };
  }, [announcements]);

  // Filtered Announcements
  const filteredAnnouncements = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return announcements.filter((a) => {
      // Property Filter
      if (propertyFilter !== "ALL") {
        if (a.property_id && a.property_id !== propertyFilter) return false;
      }

      // Category Filter
      if (categoryFilter !== "ALL" && a.category !== categoryFilter) {
        return false;
      }

      // Priority Filter
      if (priorityFilter !== "ALL" && a.priority !== priorityFilter) {
        return false;
      }

      // Status Filter
      if (statusFilter !== "ALL") {
        // One rule for what state a notice is in, shared with the badge, the
        // KPI row and the resident query.
        if (statusFilter !== "ALL" && announcementState(a).value !== statusFilter) {
          return false;
        }
      }

      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesTitle = a.title?.toLowerCase().includes(q);
        const matchesContent = a.content?.toLowerCase().includes(q);
        const matchesCategory = a.category?.toLowerCase().includes(q);
        const matchesAuthor = a.author?.user_name?.toLowerCase().includes(q);
        const matchesProperty = a.property?.property_name?.toLowerCase().includes(q);
        if (!matchesTitle && !matchesContent && !matchesCategory && !matchesAuthor && !matchesProperty) {
          return false;
        }
      }

      return true;
    });
  }, [announcements, propertyFilter, categoryFilter, priorityFilter, statusFilter, searchQuery]);

  // Actions
  const openEditor = (item: AnnouncementRecord | null) => {
    setMenuFor(null);
    setIsCreating(item === null);
    setEditingItem(item);
  };

  const closeEditor = () => {
    setIsCreating(false);
    setEditingItem(null);
  };

  const handleTogglePin = (item: AnnouncementRecord) => {
    setMenuFor(null);
    setUpdatingId(item.announcement_id);
    startTransition(async () => {
      await togglePinAnnouncement(item.announcement_id, item.is_pinned);
      setUpdatingId(null);
    });
  };

  const handleUpdateStatus = (announcementId: string, newStatus: string) => {
    setMenuFor(null);
    setUpdatingId(announcementId);
    startTransition(async () => {
      await updateAnnouncementStatus(announcementId, newStatus);
      setUpdatingId(null);
    });
  };

  const handleDelete = (announcementId: string) => {
    setMenuFor(null);
    if (!confirm("Are you sure you want to delete this announcement? This action cannot be undone.")) {
      return;
    }
    setUpdatingId(announcementId);
    startTransition(async () => {
      await deleteAnnouncement(announcementId);
      setUpdatingId(null);
    });
  };

  const getPriorityBadge = (priority: string) => {
    if (priority === "Urgent") {
      return (
        <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-extrabold flex items-center gap-1 shadow-sm">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-ping" />
          Urgent Alert
        </span>
      );
    }
    if (priority === "High") {
      return (
        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
          High Priority
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-full bg-slate-700/50 text-slate-300 border border-slate-600/50 text-[10px] font-medium">
        Normal
      </span>
    );
  };

  /*
   * Writing a notice is somewhere you go, not something that pops up.
   *
   * The form was a dialog over the list: a 1.35fr/1fr grid squeezed into
   * max-w-4xl with its own scrollbar, so the notice body — the thing being
   * written — got a box a few lines tall. Now the board steps aside and the
   * editor has the page, the way /admin/leases/[id]/charges already works.
   */
  if (isCreating || editingItem) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={closeEditor}
          className="pressable flex items-center gap-1.5 rounded-lg px-1 py-1 text-xs font-semibold text-primary transition-colors hover:text-white"
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          All notices
        </button>

        <AdminAnnouncementForm
          properties={properties}
          defaultPropertyId={defaultPropertyId}
          households={households}
          propertyName={propertyName}
          initialData={editingItem}
          onSuccess={closeEditor}
          onCancel={closeEditor}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* What residents can see, what is queued, and what is about to drop off. */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="flex items-center justify-between rounded-2xl border border-outline-variant/60 bg-surface-container p-4 shadow-lg sm:p-5">
          <div className="flex flex-col">
            <span className="text-[11px] font-medium text-on-surface-variant">On the board now</span>
            <span className="text-2xl font-bold text-emerald-300">{stats.live}</span>
            <span className="mt-0.5 text-[11px] text-on-surface-variant">Residents see these</span>
          </div>
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-300">
            <span className="material-symbols-outlined text-[24px]">campaign</span>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-2xl border border-outline-variant/60 bg-surface-container p-4 shadow-lg sm:p-5">
          <div className="flex flex-col">
            <span className="text-[11px] font-medium text-on-surface-variant">Queued to go up</span>
            <span className="text-2xl font-bold text-sky-300">{stats.scheduled}</span>
            <span className="mt-0.5 text-[11px] text-on-surface-variant">Publish date ahead</span>
          </div>
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-500/20 bg-sky-500/10 text-sky-300">
            <span className="material-symbols-outlined text-[24px]">schedule</span>
          </div>
        </div>

        <div
          className={`flex items-center justify-between rounded-2xl border bg-surface-container p-4 shadow-lg sm:p-5 ${
            stats.urgent > 0 ? "border-rose-500/40" : "border-outline-variant/60"
          }`}
        >
          <div className="flex flex-col">
            <span className="text-[11px] font-medium text-on-surface-variant">Urgent, live</span>
            <span className="text-2xl font-bold text-rose-300">{stats.urgent}</span>
            <span className="mt-0.5 text-[11px] text-on-surface-variant">Needs attention</span>
          </div>
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-rose-500/20 bg-rose-500/10 text-rose-300">
            <span className="material-symbols-outlined text-[24px]">warning</span>
          </div>
        </div>

        <div
          className={`flex items-center justify-between rounded-2xl border bg-surface-container p-4 shadow-lg sm:p-5 ${
            stats.endingSoon > 0 ? "border-amber-500/40" : "border-outline-variant/60"
          }`}
        >
          <div className="flex flex-col">
            <span className="text-[11px] font-medium text-on-surface-variant">Down within 3 days</span>
            <span className="text-2xl font-bold text-amber-300">{stats.endingSoon}</span>
            <span className="mt-0.5 text-[11px] text-on-surface-variant">Renew or let lapse</span>
          </div>
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-amber-500/20 bg-amber-500/10 text-amber-300">
            <span className="material-symbols-outlined text-[24px]">hourglass_bottom</span>
          </div>
        </div>
      </div>

      {/* CONTROLS & MULTI-FILTER BAR */}
      <div className="bg-surface-container border border-outline-variant/60 rounded-2xl p-4 shadow-lg flex flex-col gap-3">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          {/* Search Box */}
          <div className="relative flex-1">
            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant text-[18px]">
              search
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search announcements by title, content, or author..."
              className="w-full bg-surface-container-lowest border border-outline-variant/60 rounded-xl pl-9 pr-4 py-2.5 text-xs text-white placeholder:text-on-surface-variant/40 focus:outline-none focus:border-primary transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-white"
              >
                <span className="material-symbols-outlined text-[16px]">cancel</span>
              </button>
            )}
          </div>

          {/* New Announcement Action */}
          <button
            type="button"
            onClick={() => openEditor(null)}
            className="btn-primary px-4 py-2.5 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md shrink-0 pressable"
          >
            <span className="material-symbols-outlined text-[18px]">add_circle</span>
            <span>New announcement</span>
          </button>
        </div>

        {/* Filter Pills Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline-variant/30 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {/* Category Filter */}
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="bg-surface-container-lowest border border-outline-variant/60 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-primary"
            >
              <option value="ALL">All categories</option>
              <option value="Notice">General notice</option>
              <option value="Maintenance">Maintenance</option>
              <option value="Emergency">Emergency alert</option>
              <option value="Security">Security advisory</option>
              <option value="Event">Community event</option>
              <option value="Billing">Billing &amp; admin</option>
            </select>

            {/* Priority Filter */}
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="bg-surface-container-lowest border border-outline-variant/60 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-primary"
            >
              <option value="ALL">All priorities</option>
              <option value="Urgent">Urgent</option>
              <option value="High">High</option>
              <option value="Normal">Normal</option>
            </select>

            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-surface-container-lowest border border-outline-variant/60 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-primary"
            >
              <option value="ALL">Any state</option>
              <option value="Live">On the board</option>
              <option value="Scheduled">Queued</option>
              <option value="Expired">Come down</option>
              <option value="Draft">Draft</option>
              <option value="Archived">Archived</option>
            </select>

            {/* Property Filter */}
            <select
              value={propertyFilter}
              onChange={(e) => setPropertyFilter(e.target.value)}
              className="bg-surface-container-lowest border border-outline-variant/60 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-primary"
            >
              <option value="ALL">All properties</option>
              {properties.map((p) => (
                <option key={p.property_id} value={p.property_id}>
                  {p.property_name}
                </option>
              ))}
            </select>
          </div>

          {/* View Mode Toggle */}
          <div className="flex items-center gap-1 bg-surface-container-lowest p-1 rounded-xl border border-outline-variant/60">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === "grid" ? "bg-primary text-on-primary" : "text-on-surface-variant hover:text-white"
              }`}
              title="Grid Cards"
            >
              <span className="material-symbols-outlined text-[16px] block">grid_view</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === "table" ? "bg-primary text-on-primary" : "text-on-surface-variant hover:text-white"
              }`}
              title="Table View"
            >
              <span className="material-symbols-outlined text-[16px] block">table_rows</span>
            </button>
          </div>
        </div>
      </div>

      {/* ANNOUNCEMENTS DIRECTORY / FEED */}
      {filteredAnnouncements.length === 0 ? (
        <div className="p-12 text-center text-on-surface-variant border border-dashed border-outline-variant/60 rounded-3xl bg-surface-container-lowest flex flex-col items-center justify-center gap-2">
          <span className="material-symbols-outlined text-4xl opacity-40">campaign</span>
          <p className="text-sm font-semibold text-white">No announcements found matching current filters.</p>
          <p className="text-xs text-on-surface-variant">Try adjusting the category, property, or status filter.</p>
        </div>
      ) : viewMode === "grid" ? (
        /* GRID CARDS VIEW */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredAnnouncements.map((a) => {
            const catMeta = CATEGORY_MAP[a.category] || CATEGORY_MAP.Notice;
            const isItemUpdating = isPending && updatingId === a.announcement_id;
            const today = new Date();
            today.setHours(0, 0, 0, 0);
    
            return (
              <div
                key={a.announcement_id}
                {...rowOpenProps(() => openEditor(a), `Edit announcement: ${a.title}`)}
                className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border shadow-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                  a.is_pinned
                    ? "border-amber-500/40 bg-[#161c2e]"
                    : a.priority === "Urgent"
                    ? "border-rose-500/40 bg-[#1a1520]"
                    : "border-outline-variant/50 bg-surface-container"
                } hover:border-primary/50`}
              >
                {/* Cover. Drawn for every notice, the default included, so the
                    cards in a column are one height and the eye has a line to
                    follow (DEV-255). It is the top of the card now rather than
                    a bordered box in the middle of one (DEV-302). */}
                <div className="relative">
                  <CoverThumb
                    src={a.image_url}
                    alt={a.title}
                    fallback={DEFAULT_ANNOUNCEMENT_COVER}
                    className="h-32 w-full border-b border-outline-variant/40"
                  />
                  <span
                    className={`absolute left-2.5 top-2.5 rounded-full border px-2 py-0.5 text-[10px] font-bold backdrop-blur-sm ${
                      announcementState(a).chip
                    }`}
                  >
                    {announcementState(a).label}
                  </span>
                  {a.is_pinned && (
                    <span className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-200 backdrop-blur-sm">
                      <span className="material-symbols-outlined text-[13px]">push_pin</span>
                      Pinned
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col gap-2.5 p-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${catMeta.style}`}>
                      <span className="material-symbols-outlined text-[13px]">{catMeta.icon}</span>
                      {catMeta.label}
                    </span>
                    {getPriorityBadge(a.priority)}
                  </div>

                  {/* No longer a click target of its own. The whole card opens
                      the editor, so a heading that quietly did something else
                      was the bug — and as an <h3 onClick> it was unreachable
                      by keyboard anyway. */}
                  <h3 className="line-clamp-2 text-base font-bold leading-snug text-white">
                    {a.title}
                  </h3>

                  <p className="line-clamp-2 text-xs leading-relaxed text-on-surface-variant">
                    {a.content}
                  </p>

                  <div className="mt-auto flex items-center justify-between gap-2 pt-1 text-[11px] font-medium text-on-surface-variant">
                    {/* "Audience: All" on every row, because nothing ever
                        filtered by it (R23/D-27). */}
                    <span className="truncate">{a.property ? a.property.property_name : "All properties"}</span>
                    {a.author && (
                      <span className="shrink-0 truncate max-w-[110px]" title={a.author.user_name}>
                        {a.author.user_name}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-outline-variant/30 px-3 py-2">
                  <span className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-on-surface-variant">
                    <span className="material-symbols-outlined text-[14px]">calendar_month</span>
                    <span className="truncate">
                      {dayMonth(a.publish_date)} to {dayMonth(a.expiry_date, true)}
                    </span>
                  </span>

                  <div className="flex shrink-0 items-center gap-1">
                    {/* The one hint that the card itself is the action. */}
                    <span className="hidden items-center gap-1 pr-1 text-[11px] font-bold text-primary group-hover:flex">
                      <span className="material-symbols-outlined text-[15px]">edit</span>
                      Edit
                    </span>

                    <button
                      type="button"
                      onClick={() => setPreviewItem(a)}
                      className="pressable flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-on-surface-variant transition-colors hover:border-outline-variant hover:bg-surface-container-highest hover:text-white"
                      aria-label={`Preview what residents see: ${a.title}`}
                      title="Preview what residents see"
                    >
                      <span className="material-symbols-outlined text-[18px]">visibility</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setMenuFor(menuFor === a.announcement_id ? null : a.announcement_id)}
                      disabled={isItemUpdating}
                      aria-haspopup="menu"
                      aria-expanded={menuFor === a.announcement_id}
                      aria-label={`More actions for ${a.title}`}
                      className="pressable flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-on-surface-variant transition-colors hover:border-outline-variant hover:bg-surface-container-highest hover:text-white disabled:opacity-50"
                    >
                      <span className={`material-symbols-outlined text-[18px] ${isItemUpdating ? "animate-spin" : ""}`}>
                        {isItemUpdating ? "progress_activity" : "more_horiz"}
                      </span>
                    </button>
                  </div>
                </div>

                {menuFor === a.announcement_id && (
                  <>
                    {/* A button, so rowOpenProps treats a click on it as a
                        click on a control and does not also open the editor. */}
                    <button
                      type="button"
                      aria-label="Close menu"
                      onClick={() => setMenuFor(null)}
                      className="fixed inset-0 z-20 cursor-default"
                    />
                    <div
                      role="menu"
                      className="absolute bottom-12 right-3 z-30 w-52 rounded-xl border border-outline-variant bg-surface-container-highest p-1.5 shadow-2xl"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleTogglePin(a)}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-on-surface transition-colors hover:bg-surface-variant"
                      >
                        <span className="material-symbols-outlined text-[18px]">push_pin</span>
                        {a.is_pinned ? "Unpin" : "Pin to the top"}
                      </button>

                      {a.status === "Published" ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleUpdateStatus(a.announcement_id, "Archived")}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-on-surface transition-colors hover:bg-surface-variant"
                        >
                          <span className="material-symbols-outlined text-[18px]">archive</span>
                          Archive it
                        </button>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleUpdateStatus(a.announcement_id, "Published")}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/15"
                        >
                          <span className="material-symbols-outlined text-[18px]">send</span>
                          Publish
                        </button>
                      )}

                      <hr className="my-1 border-outline-variant/60" />

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleDelete(a.announcement_id)}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/15"
                      >
                        <span className="material-symbols-outlined text-[18px]">delete</span>
                        Delete
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        /* TABLE VIEW */
        <ScrollHint className="rounded-2xl border border-outline-variant/60 bg-surface-container shadow-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-container-lowest text-on-surface-variant text-[10px] tracking-wider border-b border-outline-variant/60">
              <tr>
                <th className="px-4 py-3">Announcement</th>
                <th className="px-4 py-3">Category & Scope</th>
                <th className="px-4 py-3">Urgency</th>
                <th className="px-4 py-3">Validity</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/30">
              {filteredAnnouncements.map((a) => {
                const catMeta = CATEGORY_MAP[a.category] || CATEGORY_MAP.Notice;
                const isItemUpdating = isPending && updatingId === a.announcement_id;
                const today = new Date();
                today.setHours(0, 0, 0, 0);
        
                return (
                  <tr
                    key={a.announcement_id}
                    {...rowOpenProps(() => openEditor(a), `Edit announcement: ${a.title}`)}
                    className={`cursor-pointer transition-colors hover:bg-surface-container-high/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                      a.is_pinned ? "bg-amber-500/5" : ""
                    }`}
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex items-start gap-3">
                        {/* The table had no picture at all, so an admin could
                            not tell which notice carried the lift-shutdown
                            poster without opening each one (DEV-255). */}
                        <CoverThumb
                          src={a.image_url}
                          alt={a.title}
                          fallback={DEFAULT_ANNOUNCEMENT_COVER}
                          sizes="80px"
                          className="h-11 w-16 shrink-0 rounded-lg border border-outline-variant/40"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            {a.is_pinned && (
                              <span className="material-symbols-outlined text-[15px] text-amber-400 shrink-0">
                                push_pin
                              </span>
                            )}
                            <span
                              className="block max-w-xs truncate font-bold text-white"
                              title={a.title}
                            >
                              {a.title}
                            </span>
                          </div>
                          <span className="text-[11px] text-on-surface-variant truncate block max-w-sm mt-0.5">
                            {a.content}
                          </span>
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold inline-block ${catMeta.style}`}>
                        {catMeta.label}
                      </span>
                      <div className="text-[11px] text-on-surface-variant mt-1">
                        {a.property?.property_name || "Universal Broadcast"}
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      {getPriorityBadge(a.priority)}
                    </td>

                    <td className="px-4 py-3.5 font-mono text-[11px] text-on-surface-variant">
                      <div>{new Date(a.publish_date).toLocaleDateString("en-GB")}</div>
                      <div className="text-[10px] text-on-surface-variant/70">
                        to {new Date(a.expiry_date).toLocaleDateString("en-GB")}
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        announcementState(a).chip
                      }`}
                    >
                      {announcementState(a).label}
                    </span>
                    </td>

                    <td className="px-4 py-3.5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {a.status === "Published" ? (
                          <button
                            type="button"
                            onClick={() => handleUpdateStatus(a.announcement_id, "Archived")}
                            disabled={isItemUpdating}
                            className="px-2 py-1 rounded-lg bg-surface-container-high text-on-surface-variant hover:text-white text-[11px] font-medium border border-outline-variant flex items-center gap-1 transition-all disabled:opacity-50"
                            title="Archive it"
                          >
                            {isItemUpdating ? (
                              <span className="material-symbols-outlined text-[13px] animate-spin">progress_activity</span>
                            ) : (
                              <span className="material-symbols-outlined text-[13px]">archive</span>
                            )}
                            <span className="hidden sm:inline">{isItemUpdating ? "..." : "Archive"}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleUpdateStatus(a.announcement_id, "Published")}
                            disabled={isItemUpdating}
                            className="px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 text-[11px] font-semibold border border-emerald-500/40 flex items-center gap-1 transition-all disabled:opacity-50"
                            title="Publish notice"
                          >
                            {isItemUpdating ? (
                              <span className="material-symbols-outlined text-[13px] animate-spin">progress_activity</span>
                            ) : (
                              <span className="material-symbols-outlined text-[13px]">send</span>
                            )}
                            <span className="hidden sm:inline">{isItemUpdating ? "..." : "Publish"}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleTogglePin(a)}
                          disabled={isItemUpdating}
                          className={`p-1 rounded-lg border transition-colors disabled:opacity-50 ${
                            a.is_pinned
                              ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                              : "bg-surface-container-high border-outline-variant hover:text-white"
                          }`}
                          title={a.is_pinned ? "Unpin" : "Pin"}
                        >
                          <span className={`material-symbols-outlined text-[15px] ${isItemUpdating ? "animate-spin" : ""}`}>
                            {isItemUpdating ? "progress_activity" : "push_pin"}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewItem(a)}
                          className="p-1 rounded-lg bg-surface-container-high border border-outline-variant hover:text-white"
                          aria-label={`Preview what residents see: ${a.title}`}
                          title="Preview what residents see"
                        >
                          <span className="material-symbols-outlined text-[15px]">visibility</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(a.announcement_id)}
                          disabled={isItemUpdating}
                          className="p-1 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 disabled:opacity-50"
                          title="Delete"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollHint>
      )}

      {/* FULL PREVIEW READER MODAL */}
      {previewItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-surface-container-lowest border border-outline-variant/60 rounded-3xl w-full max-w-lg p-6 sm:p-7 shadow-2xl relative flex flex-col gap-4 animate-in zoom-in-95 duration-200 dialog-h overflow-y-auto">
            {/*
              Sticky, not absolute (DEV-285).

              This panel is its own scroll container, and an absolutely
              positioned child of a scroll container scrolls with the content —
              so on a long notice the X left the screen and there was no way
              out but the backdrop. Sticky keeps it against the top of the
              scrollport. Zero height so it does not add a gap row.
            */}
            <div className="sticky top-0 z-10 flex h-0 justify-end">
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="Close"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container-high text-on-surface-variant shadow-lg transition-colors hover:text-white"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {/* Badges */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className={`px-2.5 py-0.5 rounded-full border text-xs font-bold ${
                CATEGORY_MAP[previewItem.category]?.style || ""
              }`}>
                {CATEGORY_MAP[previewItem.category]?.label || previewItem.category}
              </span>
              {getPriorityBadge(previewItem.priority)}
              <span className="text-xs text-on-surface-variant">
                {previewItem.property?.property_name ? `🏢 ${previewItem.property.property_name}` : "🌐 Universal"}
              </span>
            </div>

            {/* Title */}
            <h2 className="text-xl font-extrabold text-white tracking-tight leading-snug">
              {previewItem.title}
            </h2>

            {/* Cover image if available */}
            {previewItem.image_url && (
              <div className="relative w-full h-48 rounded-2xl overflow-hidden border border-outline-variant/40 my-1">
                <Image
                  src={previewItem.image_url}
                  alt={previewItem.title}
                  fill
                  className="object-cover"
                  unoptimized
                />
              </div>
            )}

            {/* Body */}
            <div className="text-sm text-gray-200 leading-relaxed whitespace-pre-line bg-surface-container/60 p-4 rounded-2xl border border-outline-variant/40">
              {previewItem.content}
            </div>

            {/* Attachment */}
            {previewItem.attachment_url && (
              <a
                href={previewItem.attachment_url}
                target="_blank"
                rel="noreferrer"
                className="p-3 rounded-xl bg-primary/10 border border-primary/20 text-primary text-xs font-semibold flex items-center justify-between hover:bg-primary/20 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[20px]">picture_as_pdf</span>
                  <span>Download Official Circular Document (PDF)</span>
                </div>
                <span className="material-symbols-outlined text-[16px]">download</span>
              </a>
            )}

            {/* Meta Footer */}
            <div className="flex items-center justify-between text-xs text-on-surface-variant pt-3 border-t border-outline-variant/40">
              <span>
                Published:{" "}
                {dayMonth(previewItem.publish_date, true)}
              </span>
              {previewItem.author && <span>By {previewItem.author.user_name} ({previewItem.author.role})</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
