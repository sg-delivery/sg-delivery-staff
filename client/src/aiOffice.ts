// AI Office / AI Admin Helper logic (2027-01-02, Jayson: "Can make ai
// office so I can see in the office").
//
// Pure, rule-based summarising of the REAL admin overview + inbox data
// already loaded by the Dashboard — no LLM call, no invented numbers,
// no actions. Each AI desk reports one area (Support / Orders /
// Drivers / Payments) with a plain-English bubble; anything needing a
// human decision (approve driver, payout, refund, reply) is flagged
// "needs-you" for Jayson to tap through and decide himself.

export type AiDeskStatus = "needs-you" | "working" | "all-clear";
export type AiDeskTarget = "inbox" | "orders" | "drivers" | "payments" | "security";

export interface AiDesk {
  key: "support" | "orders" | "drivers" | "payments" | "security";
  title: string;
  target: AiDeskTarget;
  status: AiDeskStatus;
  /** Headline count for the desk badge (real rows only). */
  count: number;
  /** Speech bubble: the desk's current job, plain English. */
  bubble: string;
  detail: string;
}

export interface AiUrgentItem {
  key: string;
  priority: number;
  title: string;
  detail: string;
  target: AiDeskTarget;
}

export interface AiOfficeSummary {
  today: {
    ordersToday: number;
    completedToday: number;
    cancelledToday: number;
    searching: number;
    accepted: number;
    pickedUp: number;
    revenueTodayCents: number;
    driversOnline: number;
  };
  desks: AiDesk[];
  urgent: AiUrgentItem[];
  allClear: boolean;
}

// Structural minimums of the overview/inbox rows — the real objects
// carry more fields, which are ignored here.
export interface AiOfficeOrder {
  id: number;
  status: string;
  createdAt: string;
  scheduledAt?: string | null;
  pickupWindowEnd?: string | null;
  deliveryWindowEnd?: string | null;
  deliveredAt?: string | null;
  refundNeeded?: boolean;
}
export interface AiOfficeDriver {
  name: string;
  approved?: boolean;
  rejected?: boolean;
  suspended?: boolean;
  onDuty?: boolean;
  documents?: { uploaded?: boolean }[];
}
export interface AiOfficeConversation {
  participantName?: string;
  needsAdmin?: boolean;
}
export interface AiOfficeStats {
  ordersToday?: number;
  revenueTodayCents?: number;
  payoutRequestCount?: number;
  payoutsPendingCents?: number;
  activeDrivers?: number;
}

function sgDateKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function orderNo(id: number): string {
  return `SG-${String(id).padStart(5, "0")}`;
}

/** Minutes an order is past its pickup/delivery target, or null. */
export function lateMinutes(o: AiOfficeOrder, now: number): number | null {
  if (o.status === "delivered" || o.status === "cancelled") return null;
  const targetIso =
    o.status === "picked_up" ? o.deliveryWindowEnd : o.pickupWindowEnd ?? o.scheduledAt;
  const target = targetIso ? Date.parse(targetIso) : NaN;
  if (!Number.isFinite(target)) return null;
  const mins = Math.round((now - target) / 60000);
  return mins > 0 ? mins : null;
}

export function waitingMinutes(o: AiOfficeOrder, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(o.createdAt)) / 60000));
}

export interface AiOfficeSecurity {
  blockedCount?: number;
  failedLoginsLastHour?: number;
  suspiciousLastHour?: number;
}

export function buildAiOffice(input: {
  orders: AiOfficeOrder[];
  drivers: AiOfficeDriver[];
  conversations: AiOfficeConversation[];
  stats?: AiOfficeStats | null;
  pendingProfileRequests?: number;
  aiRepliesEnabled?: boolean;
  security?: AiOfficeSecurity | null;
  now?: number;
}): AiOfficeSummary {
  const now = input.now ?? Date.now();
  const orders = input.orders ?? [];
  const drivers = input.drivers ?? [];
  const conversations = input.conversations ?? [];
  const stats = input.stats ?? {};
  const todayKey = sgDateKey(new Date(now));

  const searching = orders.filter((o) => o.status === "searching");
  const accepted = orders.filter((o) => o.status === "accepted" || o.status === "at_pickup");
  const pickedUp = orders.filter((o) => o.status === "picked_up");
  const completedToday = orders.filter(
    (o) => o.status === "delivered" && o.deliveredAt && sgDateKey(new Date(o.deliveredAt)) === todayKey,
  ).length;
  const cancelledToday = orders.filter(
    (o) => o.status === "cancelled" && sgDateKey(new Date(o.createdAt)) === todayKey,
  ).length;
  const refundOrders = orders.filter((o) => o.refundNeeded);
  const late = orders
    .map((o) => ({ order: o, mins: lateMinutes(o, now) }))
    .filter((x): x is { order: AiOfficeOrder; mins: number } => x.mins != null)
    .sort((a, b) => b.mins - a.mins);
  const longWaiting = searching
    .filter((o) => waitingMinutes(o, now) >= 10)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const pendingDrivers = drivers.filter((d) => !d.approved && !d.rejected && !d.suspended);
  const docsIncomplete = pendingDrivers.filter((d) => {
    const docs = d.documents ?? [];
    return docs.length === 0 || docs.some((x) => !x.uploaded);
  });
  const onDuty = drivers.filter((d) => d.onDuty && !d.suspended).length;

  const needsAdminChats = conversations.filter((c) => c.needsAdmin);
  const payoutCount = stats.payoutRequestCount ?? 0;
  const payoutCents = stats.payoutsPendingCents ?? 0;
  const profileRequests = input.pendingProfileRequests ?? 0;
  const security = input.security ?? {};
  const blockedCount = security.blockedCount ?? 0;
  const failedLogins = security.failedLoginsLastHour ?? 0;
  const suspicious = security.suspiciousLastHour ?? 0;

  const urgent: AiUrgentItem[] = [];
  if (blockedCount > 0) {
    urgent.push({
      key: "security",
      priority: 0,
      title: `AI Security blocked ${blockedCount} ${plural(blockedCount, "IP", "IPs")}`,
      detail: `${failedLogins} failed logins, ${suspicious} strange requests in the last hour — tap AI Security to see`,
      target: "security",
    });
  }
  if (refundOrders.length > 0) {
    urgent.push({
      key: "refund",
      priority: 1,
      title: `${refundOrders.length} card ${plural(refundOrders.length, "refund", "refunds")} needed`,
      detail: refundOrders.map((o) => orderNo(o.id)).join(", ") + " — refund in HitPay, then check Payments",
      target: "payments",
    });
  }
  if (late.length > 0) {
    urgent.push({
      key: "late",
      priority: 2,
      title: `${late.length} late ${plural(late.length, "order", "orders")}`,
      detail: late.slice(0, 3).map((x) => `${orderNo(x.order.id)} late ${x.mins} min`).join(", "),
      target: "orders",
    });
  }
  if (longWaiting.length > 0) {
    urgent.push({
      key: "no-driver",
      priority: 3,
      title: `${longWaiting.length} ${plural(longWaiting.length, "order", "orders")} waiting 10+ min, no driver`,
      detail: longWaiting
        .slice(0, 3)
        .map((o) => `${orderNo(o.id)} waiting ${waitingMinutes(o, now)} min`)
        .join(", "),
      target: "orders",
    });
  } else if (searching.length > 0) {
    urgent.push({
      key: "searching",
      priority: 6,
      title: `${searching.length} ${plural(searching.length, "order", "orders")} waiting for a driver`,
      detail: searching
        .slice(0, 3)
        .map((o) => `${orderNo(o.id)} waiting ${waitingMinutes(o, now)} min`)
        .join(", "),
      target: "orders",
    });
  }
  if (needsAdminChats.length > 0) {
    urgent.push({
      key: "chats",
      priority: 4,
      title: `${needsAdminChats.length} ${plural(needsAdminChats.length, "chat needs", "chats need")} you`,
      detail: needsAdminChats.map((c) => c.participantName).filter(Boolean).slice(0, 4).join(", "),
      target: "inbox",
    });
  }
  if (payoutCount > 0) {
    urgent.push({
      key: "payouts",
      priority: 5,
      title: `${payoutCount} payout ${plural(payoutCount, "request", "requests")} pending`,
      detail: `S$${(payoutCents / 100).toFixed(2)} waiting — you approve in Payments`,
      target: "payments",
    });
  }
  if (pendingDrivers.length > 0) {
    urgent.push({
      key: "drivers",
      priority: 7,
      title: `${pendingDrivers.length} ${plural(pendingDrivers.length, "driver", "drivers")} waiting approval`,
      detail:
        docsIncomplete.length > 0
          ? `${docsIncomplete.length} with documents not complete`
          : "Documents complete — ready for your approval",
      target: "drivers",
    });
  }
  if (profileRequests > 0) {
    urgent.push({
      key: "profile-requests",
      priority: 8,
      title: `${profileRequests} profile-change ${plural(profileRequests, "request", "requests")}`,
      detail: "Only you can change driver profile details",
      target: "drivers",
    });
  }
  urgent.sort((a, b) => a.priority - b.priority);

  const activeOrders = searching.length + accepted.length + pickedUp.length;
  const desks: AiDesk[] = [
    {
      key: "support",
      title: "AI Support",
      target: "inbox",
      status: needsAdminChats.length > 0 ? "needs-you" : input.aiRepliesEnabled ? "working" : "all-clear",
      count: needsAdminChats.length,
      bubble:
        needsAdminChats.length > 0
          ? `${needsAdminChats.length} ${plural(needsAdminChats.length, "chat needs", "chats need")} you, boss.`
          : input.aiRepliesEnabled
            ? "Watching messages. All clear."
            : "Auto-reply is off. No chats need you.",
      detail: input.aiRepliesEnabled ? "Auto-reply on" : "Auto-reply off",
    },
    {
      key: "orders",
      title: "AI Orders",
      target: "orders",
      status:
        late.length > 0 || longWaiting.length > 0
          ? "needs-you"
          : activeOrders > 0
            ? "working"
            : "all-clear",
      count: late.length + longWaiting.length,
      bubble:
        late.length > 0
          ? `${orderNo(late[0].order.id)} late ${late[0].mins} min. Please check.`
          : longWaiting.length > 0
            ? `${orderNo(longWaiting[0].id)} no driver ${waitingMinutes(longWaiting[0], now)} min.`
            : searching.length > 0
              ? `${searching.length} waiting for driver. Watching.`
              : activeOrders > 0
                ? `${activeOrders} ${plural(activeOrders, "order", "orders")} moving. All good.`
                : "No open orders. All clear.",
      detail: `${searching.length} waiting · ${accepted.length} accepted · ${pickedUp.length} picked up`,
    },
    {
      key: "drivers",
      title: "AI Drivers",
      target: "drivers",
      status: pendingDrivers.length > 0 || profileRequests > 0 ? "needs-you" : onDuty > 0 ? "working" : "all-clear",
      count: pendingDrivers.length + profileRequests,
      bubble:
        pendingDrivers.length > 0
          ? `${pendingDrivers.length} ${plural(pendingDrivers.length, "driver", "drivers")} waiting approval${docsIncomplete.length ? `, ${docsIncomplete.length} documents not complete` : ""}.`
          : profileRequests > 0
            ? `${profileRequests} profile-change ${plural(profileRequests, "request", "requests")} for you.`
            : onDuty > 0
              ? `${onDuty} ${plural(onDuty, "driver", "drivers")} on duty. All clear.`
              : "No drivers on duty. All clear.",
      detail: `${onDuty} on duty · ${pendingDrivers.length} pending`,
    },
    {
      key: "payments",
      title: "AI Payments",
      target: "payments",
      status: refundOrders.length > 0 || payoutCount > 0 ? "needs-you" : "all-clear",
      count: refundOrders.length + payoutCount,
      bubble:
        refundOrders.length > 0
          ? `${refundOrders.length} card ${plural(refundOrders.length, "refund", "refunds")} needed. You refund in HitPay.`
          : payoutCount > 0
            ? `${payoutCount} payout ${plural(payoutCount, "request", "requests")}, S$${(payoutCents / 100).toFixed(2)}. You approve.`
            : "No payout or refund waiting. All clear.",
      detail: `S$${(payoutCents / 100).toFixed(2)} payout pending`,
    },
    {
      key: "security",
      title: "AI Security",
      target: "security",
      status: blockedCount > 0 ? "needs-you" : failedLogins >= 3 || suspicious > 0 ? "working" : "all-clear",
      count: blockedCount,
      bubble:
        blockedCount > 0
          ? `Blocked ${blockedCount} bad ${plural(blockedCount, "IP", "IPs")}, boss. Tap to see.`
          : failedLogins >= 3
            ? `${failedLogins} failed logins last hour. Watching closely.`
            : suspicious > 0
              ? `${suspicious} strange ${plural(suspicious, "request", "requests")} stopped. Watching.`
              : "Guarding the door. All clear.",
      detail: `${failedLogins} failed logins · ${suspicious} strange requests (1h)`,
    },
  ];

  return {
    today: {
      ordersToday: stats.ordersToday ?? orders.filter((o) => sgDateKey(new Date(o.createdAt)) === todayKey).length,
      completedToday,
      cancelledToday,
      searching: searching.length,
      accepted: accepted.length,
      pickedUp: pickedUp.length,
      revenueTodayCents: stats.revenueTodayCents ?? 0,
      driversOnline: stats.activeDrivers ?? onDuty,
    },
    desks,
    urgent,
    allClear: urgent.length === 0,
  };
}

// Suggested reply drafts for the Staff Inbox. One tap fills the reply
// box; the admin edits and sends himself — never auto-sent. Drafts
// state no order facts (the inbox view has no verified order status),
// so nothing can be invented.
export function suggestedDrafts(input: {
  role: string;
  lastMessage?: string;
}): { label: string; text: string }[] {
  const msg = (input.lastMessage ?? "").toLowerCase();
  const drafts: { label: string; text: string }[] = [];
  if (/document|licen[cs]e|nric|insurance|upload|photo/.test(msg)) {
    drafts.push({
      label: "Documents needed",
      text: "Hi, please upload your documents in the Driver app under Profile → My documents (NRIC, licence, insurance, vehicle photo). Once complete, we will check and approve. Thank you.",
    });
  }
  if (/payout|withdraw|wallet|bank|pay|money|salary/.test(msg)) {
    drafts.push({
      label: "Payout pending",
      text: "Hi, your payout request is received and pending admin approval. We will update you here once it is approved. Thank you for your patience.",
    });
  }
  if (/order|delivery|pickup|driver|late|where|status|parcel|job/.test(msg)) {
    drafts.push({
      label: "Checking order",
      text: "Hi, thanks for your message. I am checking your order now and will update you here shortly.",
    });
  }
  drafts.push({
    label: "Received, checking",
    text: "Hi, thanks for your message. We received it and are checking now. We will reply here shortly.",
  });
  if (input.role === "driver") {
    drafts.push({
      label: "Documents reminder",
      text: "Hi, please make sure your documents are uploaded in the Driver app (Profile → My documents) so we can approve your account. Thank you.",
    });
  }
  return drafts.slice(0, 3);
}
