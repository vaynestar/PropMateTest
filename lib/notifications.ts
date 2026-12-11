import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { todayDateMY } from "@/lib/short-date";

export type NotificationItem = {
  id: string;
  type: "TICKET" | "VISITOR" | "BILLING" | "BOOKING" | "NOTICE" | "SYSTEM";
  title: string;
  message: string;
  timestamp: Date;
  isRead: boolean;
  href: string;
  urgency?: "CRITICAL" | "HIGH" | "NORMAL" | "INFO";
};

export async function getAdminNotifications(): Promise<NotificationItem[]> {
  const user = await getSessionUser();
  const now = new Date();
  const twelveHoursAgo = new Date(now.getTime() - 12 * 60 * 60 * 1000);

  const notifications: NotificationItem[] = [];

  try {
    /*
     * 1. Tickets wanting attention.
     *
     * This asked for Urgent or High only, and a resident's ticket is always
     * raised as Medium - there is no urgency picker on the resident form. So
     * no report a resident ever made reached this bell (R15). An Open ticket
     * nobody has picked up is exactly what the office needs telling about,
     * whatever its priority; In Progress ones already have an owner, so they
     * stay in on priority alone.
     */
    const urgentTickets = await prisma.ticket.findMany({
      where: {
        OR: [
          { status: "Open" },
          { status: "In Progress", priority: { in: ["Urgent", "High"] } },
        ],
      },
      include: {
        lease: { include: { unit: { select: { unit_number: true } } } },
      },
      orderBy: { created_at: "desc" },
      take: 5,
    });

    urgentTickets.forEach((t) => {
      const unit = t.lease?.unit?.unit_number || "Common area";
      notifications.push({
        id: `tkt-${t.ticket_id}`,
        type: "TICKET",
        title: t.status === "Open" ? `New ticket: ${t.title}` : `${t.priority} ticket: ${t.title}`,
        message:
          t.status === "Open"
            ? `Unit ${unit} · nobody has picked this up yet`
            : `Unit ${unit} · ${t.priority.toLowerCase()} priority, in progress`,
        timestamp: t.created_at,
        isRead: false,
        href: "/admin/maintenance",
        urgency:
          t.priority === "Urgent" ? "CRITICAL" : t.priority === "High" ? "HIGH" : "NORMAL",
      });
    });

    // 2. Overstay / Active Visitors
    const overstayVisitors = await prisma.visitor.findMany({
      where: {
        check_in_time: { lte: twelveHoursAgo },
        check_out_time: null,
      },
      include: {
        lease: { include: { unit: { select: { unit_number: true } } } },
      },
      take: 5,
    });

    overstayVisitors.forEach((v) => {
      notifications.push({
        id: `vis-${v.visitor_id}`,
        type: "VISITOR",
        title: `Overstay Warning: ${v.visitor_name}`,
        message: `Visiting Unit ${v.lease?.unit?.unit_number || "Premises"} (>12h on-site)`,
        timestamp: v.check_in_time || now,
        isRead: false,
        href: "/admin/visitors",
        urgency: "HIGH",
      });
    });

    /*
     * A "Pending Facility Bookings" section stood here. Booking approval was
     * removed in DEV-146 - a booking is Confirmed when made - so no row has
     * been Pending since, and this branch could never produce anything.
     */

    // 4. Overdue Invoices
    /*
     * This queried `status: "Overdue"`. Nothing ever writes that status -
     * overdue is *derived*: unpaid and past its due date (DEV-139). So with 33
     * invoices overdue, the admin bell's overdue section had never fired once.
     */
    const overdueInvoices = await prisma.invoice.findMany({
      where: {
        status: "Unpaid",
        due_date: { lt: now },
      },
      include: {
        lease: {
          include: {
            unit: { select: { unit_number: true } },
            tenant: { select: { user_name: true } },
          },
        },
      },
      orderBy: { due_date: "asc" },
      take: 5,
    });

    overdueInvoices.forEach((inv) => {
      notifications.push({
        id: `inv-${inv.invoice_id}`,
        type: "BILLING",
        title: `Overdue Invoice: RM ${Number(inv.total_amount).toFixed(2)}`,
        message: `Unit ${inv.lease.unit.unit_number} (${inv.lease.tenant.user_name}) · ${daysSince(inv.due_date)} days late`,
        timestamp: inv.due_date,
        isRead: false,
        // To the tenancy, not the whole list (DEV-164).
        href: `/admin/invoices?lease=${inv.lease_id}`,
        urgency: "HIGH",
      });
    });

    // Payment proof waiting for the office to verify
    const toVerify = await prisma.paymentTransaction.findMany({
      where: { payment_method: "Bank transfer", transaction_status: "Pending" },
      select: {
        transaction_id: true,
        reference_number: true,
        transaction_amount: true,
        created_at: true,
        invoice: {
          select: {
            invoice_no: true,
            lease_id: true,
            lease: { select: { unit: { select: { unit_number: true } }, tenant: { select: { user_name: true } } } },
          },
        },
      },
      orderBy: { created_at: "desc" },
      take: 5,
    });
    toVerify.forEach((t) => {
      notifications.push({
        id: `pay-${t.transaction_id}`,
        type: "BILLING",
        title: `Payment to verify: RM ${Number(t.transaction_amount).toFixed(2)}`,
        message: `${t.invoice.invoice_no} · Unit ${t.invoice.lease.unit.unit_number} (${t.invoice.lease.tenant.user_name}) · ref ${t.reference_number ?? "-"}`,
        timestamp: t.created_at,
        isRead: false,
        href: `/admin/invoices?lease=${t.invoice.lease_id}`,
        urgency: "HIGH",
      });
    });

    /*
     * 4b. A resident answered, or sent a photo (DEV-293).
     *
     * Reported: "i try resdient upload image, then admin wont notify for it as
     * well." Correct, and wider than the upload — this feed had no
     * `ticketComment` source at all, so NOTHING a resident wrote on an existing
     * ticket reached the office. A photo arrives as a comment with an
     * attachment, so it vanished the same way.
     *
     * DEV-286 fixed this in one direction only: the office replies, the
     * resident is told. The mirror was never built, which is the worse half —
     * the office is the side that has to act, and a resident answering "it is
     * still leaking" was talking to nobody.
     *
     * Only non-internal comments by a non-admin, on tickets that are still
     * open, since a reply on a closed ticket is not work waiting.
     */
    const residentReplies = await prisma.ticketComment.findMany({
      where: {
        is_internal: false,
        author: { role: { not: "Admin" } },
        created_at: { gte: new Date(now.getTime() - 7 * 86_400_000) },
        ticket: { status: { notIn: ["Resolved", "Closed"] } },
      },
      orderBy: { created_at: "desc" },
      take: 5,
      select: {
        comment_id: true,
        message_text: true,
        created_at: true,
        author: { select: { user_name: true } },
        _count: { select: { attachments: true } },
        ticket: {
          select: {
            ticket_id: true,
            ticket_no: true,
            title: true,
            lease: { select: { unit: { select: { unit_number: true } } } },
          },
        },
      },
    });
    residentReplies.forEach((c) => {
      const unit = c.ticket.lease?.unit?.unit_number ?? "Common area";
      const photos = c._count.attachments;
      const body = c.message_text.trim();
      const shown = body.length > 120 ? `${body.slice(0, 119)}…` : body;
      notifications.push({
        id: `tktreply-${c.comment_id}`,
        type: "TICKET",
        title: `${c.author.user_name} replied: ${c.ticket.title}`,
        message:
          `Unit ${unit} · ${c.ticket.ticket_no ?? "ticket"}` +
          (photos > 0 ? ` · ${photos} photo${photos > 1 ? "s" : ""}` : "") +
          (shown ? ` · ${shown}` : ""),
        timestamp: c.created_at,
        isRead: false,
        href: `/admin/maintenance/${c.ticket.ticket_id}`,
        urgency: "NORMAL",
      });
    });

    // 5. Database Notifications for the current user
    if (user?.userId) {
      const dbNotifs = await prisma.notification.findMany({
        where: { user_id: user.userId },
        orderBy: { created_at: "desc" },
        take: 10,
      });

      dbNotifs.forEach((n) => {
        notifications.push({
          id: `db-${n.notification_id}`,
          type: "SYSTEM",
          title: n.title,
          message: n.message,
          timestamp: n.created_at,
          isRead: n.is_read,
          href: "/admin",
          urgency: "INFO",
        });
      });
    }
  } catch (err) {
    console.error("Error generating admin notifications:", err);
  }

  // Sort by timestamp newest first
  return notifications.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime()).slice(0, 15);
}

function daysSince(date: Date) {
  return Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 86_400_000));
}

function shortDate(date: Date | string) {
  return new Date(date).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    timeZone: "Asia/Kuala_Lumpur",
  });
}

/**
 * What a resident should be told about, without having to go and look.
 *
 * There was no resident feed at all - only getAdminNotifications - and the bell
 * in the resident header was a button with no handler. Every loop that starts
 * with a resident ran one way: raise a ticket, and nothing says when it is
 * fixed; the same for an invoice, a booking, a notice, a guest at the gate.
 * They could see each of these by opening the right page. Nothing told them to.
 *
 * Derived from the records, like the admin feed - the `notifications` table
 * has no writer, and a feed that depends on every action remembering to write
 * a row is one missed call away from lying. Ids are stable (`tkt-<id>` etc.)
 * so read state can be kept per device.
 *
 * Invoices follow getResidentInvoices exactly - issued only, never Drafts
 * (F7) - so the bell and the Invoices page never disagree.
 */
export async function getResidentNotifications(): Promise<NotificationItem[]> {
  const user = await getSessionUser();
  if (!user?.userId || user.role !== "Resident") return [];
  return getResidentNotificationsFor(user.userId);
}

/**
 * The feed for one resident. Split out so it can be exercised without a
 * session.
 *
 * `full` is for the notifications PAGE (DEV-300). The page's own line says
 * "Everything the office has sent you", and it was showing at most fifteen
 * items with at most five from any one source — so a resident who had been
 * sent six messages could not reach the sixth from anywhere in the app. The
 * bell keeps the short list: it answers "is there anything I have to do?",
 * and a popover is the wrong place for ninety rows.
 */
export async function getResidentNotificationsFor(
  userId: string,
  { full = false }: { full?: boolean } = {}
): Promise<NotificationItem[]> {
  // Per source, and overall. The bell's numbers are unchanged.
  const take = full ? 40 : 5;
  const cap = full ? 120 : 15;
  const user = { userId };
  const now = new Date();
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000);
  const items: NotificationItem[] = [];

  try {
    const leases = await prisma.tenantLease.findMany({
      where: { user_id: user.userId, status: "Active" },
      select: { lease_id: true, unit: { select: { property_id: true } } },
    });
    const leaseIds = leases.map((l) => l.lease_id);
    const propertyIds = Array.from(new Set(leases.map((l) => l.unit.property_id)));

    /*
     * 1a. Their ticket has moved along but is not finished.
     *
     * Only Resolved and Closed were reported, so a resident heard nothing
     * between raising a report and its being done - including when the office
     * put it on hold, which is exactly when someone wonders if it was received
     * at all (R16).
     */
    const moving = await prisma.ticket.findMany({
      where: {
        OR: [{ requester_id: user.userId }, { lease_id: { in: leaseIds } }],
        status: { in: ["In Progress", "KIV"] },
        modified_at: { gte: days(14) },
      },
      orderBy: { modified_at: "desc" },
      take,
    });
    moving.forEach((t) => {
      const onHold = t.status === "KIV";
      items.push({
        id: `tkt-${t.ticket_id}-${t.status}`,
        type: "TICKET",
        title: onHold ? `On hold: ${t.title}` : `Being worked on: ${t.title}`,
        message: t.remark?.trim() || (onHold ? "The office has put this on hold." : "Someone is on it."),
        timestamp: t.modified_at,
        isRead: false,
        href: "/resident/maintenance",
        urgency: "INFO",
      });
    });

    /*
     * 1b. The office replied (DEV-286).
     *
     * Reported: "i try writing comment for tickets, i wrote using admin, but
     * resident tan wei jie never received notification for admin replied to
     * your ticket." Correct — nothing produced one.
     *
     * This feed is derived, not stored: `getResidentNotificationsFor` builds
     * every item from a record, and the only ticket records it read were the
     * STATUS ones above and the resolved ones below. A reply that did not
     * also move the status therefore notified nobody — while the admin's
     * composer said, in as many words, "The resident is notified in the app."
     *
     * Internal notes are excluded here as well as in the thread query. A note
     * the office writes to itself must not announce itself to the resident,
     * and a notification carrying its title would leak it even if the body
     * never did.
     */
    const replies = await prisma.ticketComment.findMany({
      where: {
        is_internal: false,
        user_id: { not: user.userId },
        author: { role: "Admin" },
        created_at: { gte: days(14) },
        ticket: { OR: [{ requester_id: user.userId }, { lease_id: { in: leaseIds } }] },
      },
      orderBy: { created_at: "desc" },
      take,
      select: {
        comment_id: true,
        message_text: true,
        created_at: true,
        ticket: { select: { ticket_id: true, title: true } },
      },
    });
    replies.forEach((c) => {
      const body = c.message_text.trim();
      items.push({
        id: `tktmsg-${c.comment_id}`,
        type: "TICKET",
        title: `The office replied: ${c.ticket.title}`,
        // The reply itself, trimmed — a notification saying only "you have a
        // reply" makes the resident open the app to learn nothing.
        // On the page the resident opened on purpose, a notice is not cut
        // short; in the bell it still is (DEV-300).
        message: full || body.length <= 140 ? body : `${body.slice(0, 139)}…`,
        timestamp: c.created_at,
        isRead: false,
        href: "/resident/maintenance",
        urgency: "NORMAL",
      });
    });

    // 1. Tickets they raised that have been dealt with
    const resolved = await prisma.ticket.findMany({
      where: {
        OR: [{ requester_id: user.userId }, { lease_id: { in: leaseIds } }],
        status: { in: ["Resolved", "Closed"] },
        resolved_at: { gte: days(14) },
      },
      orderBy: { resolved_at: "desc" },
      take,
    });
    resolved.forEach((t) => {
      items.push({
        id: `tkt-${t.ticket_id}-${t.status}`,
        type: "TICKET",
        title: `Ticket ${t.status.toLowerCase()}: ${t.title}`,
        message: t.remark?.trim() || "Open Helpdesk to see what was done.",
        timestamp: t.resolved_at ?? now,
        isRead: false,
        href: "/resident/maintenance",
        urgency: "INFO",
      });
    });

    if (leaseIds.length > 0) {
      // 2. Money: overdue first, then anything new this month
      const unpaid = await prisma.invoice.findMany({
        where: { lease_id: { in: leaseIds }, status: "Unpaid", issued_at: { not: null } },
        orderBy: { due_date: "asc" },
        take: full ? 40 : 10,
      });
      unpaid.forEach((inv) => {
        const amount = `RM ${Number(inv.total_amount).toFixed(2)}`;
        if (inv.due_date < now) {
          items.push({
            id: `inv-${inv.invoice_id}-overdue`,
            type: "BILLING",
            title: `Overdue: ${amount}`,
            message: `${inv.invoice_no} was due ${shortDate(inv.due_date)} · ${daysSince(inv.due_date)} days late`,
            timestamp: inv.due_date,
            isRead: false,
            href: "/resident/invoices",
            urgency: "HIGH",
          });
        } else if (inv.invoice_date >= days(30)) {
          items.push({
            id: `inv-${inv.invoice_id}-new`,
            type: "BILLING",
            title: `New invoice: ${amount}`,
            message: `${inv.invoice_no} · due ${shortDate(inv.due_date)}`,
            timestamp: inv.invoice_date,
            isRead: false,
            href: "/resident/invoices",
            urgency: "NORMAL",
          });
        }
      });

      // 2b. An invoice the office voided. They saw it, then it vanished.
      const voided = await prisma.invoice.findMany({
        where: {
          lease_id: { in: leaseIds },
          status: "Voided",
          issued_at: { not: null },
          modified_at: { gte: days(14) },
        },
        orderBy: { modified_at: "desc" },
        take,
      });
      voided.forEach((inv) => {
        items.push({
          id: `inv-${inv.invoice_id}-voided`,
          type: "BILLING",
          title: `Cancelled: ${inv.invoice_no}`,
          message: `The office cancelled this invoice. Nothing is owed on it.`,
          timestamp: inv.modified_at,
          isRead: false,
          href: `/resident/invoices/${inv.invoice_id}`,
          urgency: "INFO",
        });
      });

      /*
       * 3. Their bookings in the next two days.
       *
       * Matched on lease_id alone, while the My Bookings list reads by
       * user_id - so a booking the office made for them, or one on a second
       * tenancy, showed on the page and never in the bell (R23/D-26).
       */
      const soon = await prisma.booking.findMany({
        where: {
          OR: [{ user_id: user.userId }, { lease_id: { in: leaseIds } }],
          booking_status: "Confirmed",
          booking_date: { gte: days(1), lte: new Date(now.getTime() + 2 * 86_400_000) },
        },
        include: { facility: { select: { facility_name: true } } },
        orderBy: { booking_date: "asc" },
        take,
      });
      soon
        .filter((b) => new Date(b.end_time) > now)
        .forEach((b) => {
          const t = (d: Date) =>
            new Date(d).toLocaleTimeString("en-GB", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "Asia/Kuala_Lumpur",
            });
          items.push({
            id: `book-${b.booking_id}`,
            type: "BOOKING",
            title: `Coming up: ${b.facility.facility_name}`,
            message: `${shortDate(b.booking_date)}, ${t(b.start_time)}–${t(b.end_time)}`,
            timestamp: b.created_at,
            isRead: false,
            href: "/resident/facilities",
            urgency: "NORMAL",
          });
        });

      // 3b. A booking cancelled by someone other than them - the office.
      const cancelled = await prisma.booking.findMany({
        where: {
          OR: [{ user_id: user.userId }, { lease_id: { in: leaseIds } }],
          booking_status: "Cancelled",
          modified_at: { gte: days(14) },
          NOT: { modified_by: user.userId },
        },
        include: { facility: { select: { facility_name: true } } },
        orderBy: { modified_at: "desc" },
        take,
      });
      cancelled.forEach((b) => {
        items.push({
          id: `book-${b.booking_id}-cancelled`,
          type: "BOOKING",
          title: `Booking cancelled: ${b.facility.facility_name}`,
          message: b.cancellation_reason?.trim()
            ? `${shortDate(b.booking_date)} · ${b.cancellation_reason}`
            : `${shortDate(b.booking_date)} · cancelled by the management office`,
          timestamp: b.modified_at,
          isRead: false,
          href: "/resident/facilities",
          urgency: "HIGH",
        });
      });

      // 4. A guest of theirs has arrived
      const arrived = await prisma.visitor.findMany({
        where: {
          lease_id: { in: leaseIds },
          status: "Checked In",
          check_in_time: { gte: new Date(now.getTime() - 12 * 3_600_000) },
        },
        orderBy: { check_in_time: "desc" },
        take,
      });
      arrived.forEach((v) => {
        items.push({
          id: `vis-${v.visitor_id}-in`,
          type: "VISITOR",
          title: `Your guest has arrived: ${v.visitor_name}`,
          message: v.vehicle_plate
            ? `Checked in at the gate · ${v.vehicle_plate}`
            : "Checked in at the gate",
          timestamp: v.check_in_time ?? now,
          isRead: false,
          href: "/resident/visitors",
          urgency: "INFO",
        });
      });
    }

    // Their payment proof has been reviewed
    if (leaseIds.length > 0) {
      const reviewed = await prisma.paymentTransaction.findMany({
        where: {
          payment_method: "Bank transfer",
          transaction_status: { in: ["Success", "Rejected"] },
          reviewed_at: { gte: days(14) },
          invoice: { lease_id: { in: leaseIds } },
        },
        select: {
          transaction_id: true,
          transaction_status: true,
          review_note: true,
          reviewed_at: true,
          invoice_id: true,
          invoice: { select: { invoice_no: true } },
        },
        orderBy: { reviewed_at: "desc" },
        take,
      });
      reviewed.forEach((t) => {
        const ok = t.transaction_status === "Success";
        items.push({
          id: `pay-${t.transaction_id}-${t.transaction_status}`,
          type: "BILLING",
          title: ok ? `Payment confirmed: ${t.invoice.invoice_no}` : `Payment not accepted: ${t.invoice.invoice_no}`,
          message: ok ? "The office checked your proof. This invoice is paid." : t.review_note ?? "Please send your proof again.",
          timestamp: t.reviewed_at ?? now,
          isRead: false,
          href: `/resident/invoices/${t.invoice_id}`,
          urgency: ok ? "INFO" : "HIGH",
        });
      });
    }

    // 5. Notices that went up this week - the same rule the notice board uses
    if (propertyIds.length > 0) {
      const today = todayDateMY();
      const notices = await prisma.announcement.findMany({
        where: {
          OR: [{ property_id: { in: propertyIds } }, { property_id: null }],
          status: "Published",
          publish_date: { lte: today, gte: days(7) },
          expiry_date: { gte: today },
        },
        orderBy: { publish_date: "desc" },
        take,
      });
      notices.forEach((a) => {
        const urgent = a.priority === "Urgent" || a.priority === "High";
        items.push({
          id: `ann-${a.announcement_id}`,
          type: "NOTICE",
          title: urgent ? `Important notice: ${a.title}` : `New notice: ${a.title}`,
          message: a.category,
          timestamp: a.publish_date,
          isRead: false,
          href: "/resident/announcements",
          urgency: urgent ? "HIGH" : "INFO",
        });
      });
    }
    /*
     * 6. Notifications written FOR this resident (DEV-254).
     *
     * Every source above is derived — the feed looks at tickets, invoices,
     * bookings and notices and works out what is worth saying. Nothing read
     * the `notifications` table, so a row written for a resident reached
     * nobody; only the admin branch of this file ever looked at it.
     *
     * The arrears screen sends payment reminders as rows in that table, so
     * this is what makes them land.
     */
    if (user?.userId) {
      const written = await prisma.notification.findMany({
        where: { user_id: user.userId },
        orderBy: { sent_at: "desc" },
        take,
      });
      written.forEach((n) => {
        const chase =
          n.notification_type === "PAYMENT_REMINDER" || n.notification_type === "PAYMENT_FINAL_NOTICE";
        items.push({
          id: `db-${n.notification_id}`,
          type: chase ? "BILLING" : "SYSTEM",
          title: n.title,
          message: n.message,
          timestamp: n.sent_at,
          isRead: n.is_read,
          href: chase ? "/resident/invoices" : "/resident",
          urgency: n.notification_type === "PAYMENT_FINAL_NOTICE" ? "CRITICAL" : chase ? "HIGH" : "INFO",
        });
      });
    }
  } catch (err) {
    console.error("Error generating resident notifications:", err);
  }

  return items.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime()).slice(0, cap);
}
