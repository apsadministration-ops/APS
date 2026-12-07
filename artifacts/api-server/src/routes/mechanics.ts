import { Router, type IRouter } from "express";
import { eq, and, count, avg, isNotNull, desc, inArray } from "drizzle-orm";
import { db, usersTable, jobsTable, favoritesTable, flagsTable, vehiclesTable } from "@workspace/db";
import { findServiceBySlug } from "@workspace/tier-catalog";
import { authenticate, requireActiveMechanic, type AuthRequest } from "../middlewares/authenticate";

const router: IRouter = Router();

/** "Available now" auto-expires this long after the mechanic switches it on. */
export const AVAILABLE_NOW_TTL_MS = 12 * 60 * 60 * 1000;
/** Job states where the mechanic is busy on someone's car right now. */
const BUSY_STATUSES = ["EN_ROUTE", "IN_PROGRESS"] as const;
/** Used only when a mechanic row predates the service-radius field. */
const DEFAULT_SERVICE_RADIUS_MILES = 25;

type UserRow = typeof usersTable.$inferSelect;

function availableNowExpiresAt(since: Date | null | undefined): Date | null {
  return since ? new Date(since.getTime() + AVAILABLE_NOW_TTL_MS) : null;
}

function isSwitchedOn(m: UserRow, now = Date.now()): boolean {
  const exp = availableNowExpiresAt(m.availableNowSince);
  return exp != null && exp.getTime() > now;
}

function milesBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

/** Customer location is inside the mechanic's home location + service radius. */
function coversLocation(m: UserRow, lat: number | null, lng: number | null): boolean {
  if (lat == null || lng == null || m.homeLat == null || m.homeLng == null) return false;
  const radius = m.serviceRadiusMiles ?? DEFAULT_SERVICE_RADIUS_MILES;
  return milesBetween(m.homeLat, m.homeLng, lat, lng) <= radius;
}

async function busyMechanicIds(ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db.select({ mechanicId: jobsTable.mechanicId }).from(jobsTable)
    .where(and(inArray(jobsTable.mechanicId, ids), inArray(jobsTable.status, [...BUSY_STATUSES])));
  return new Set(rows.map((r) => r.mechanicId!).filter((id) => id != null));
}

/**
 * Active = approved mechanic + "Available now" switched on (and not expired)
 * + not currently on an en-route/in-progress job + (when a customer location
 * is supplied) the customer is inside their service radius.
 */
async function activeFlags(mechanics: UserRow[], customer: { lat: number | null; lng: number | null } | null): Promise<Map<number, boolean>> {
  const on = mechanics.filter((m) => m.status === "active" && isSwitchedOn(m));
  const busy = await busyMechanicIds(on.map((m) => m.id));
  const out = new Map<number, boolean>();
  for (const m of mechanics) out.set(m.id, false);
  for (const m of on) {
    if (busy.has(m.id)) continue;
    if (customer && !coversLocation(m, customer.lat, customer.lng)) continue;
    out.set(m.id, true);
  }
  return out;
}

async function summarize(m: UserRow, isFavorite: boolean, isActive: boolean) {
  const [stats] = await db
    .select({ avg: avg(jobsTable.rating).as("avg"), n: count(jobsTable.id).as("n") })
    .from(jobsTable)
    .where(and(eq(jobsTable.mechanicId, m.id), isNotNull(jobsTable.rating)));
  const [done] = await db
    .select({ n: count(jobsTable.id).as("n") })
    .from(jobsTable)
    .where(and(eq(jobsTable.mechanicId, m.id), eq(jobsTable.status, "PAID")));
  const [flagged] = await db
    .select({ n: count(flagsTable.id).as("n") })
    .from(flagsTable)
    .where(eq(flagsTable.targetId, m.id));
  return {
    id: m.id,
    name: m.name,
    mechanicTier: m.mechanicTier ?? null,
    certifications: m.certifications ?? null,
    city: m.city ?? null,
    region: m.region ?? null,
    averageRating: stats?.avg != null ? Number(stats.avg) : null,
    reviewCount: Number(stats?.n ?? 0),
    completedJobs: Number(done?.n ?? 0),
    isFavorite,
    flagCount: Number(flagged?.n ?? 0),
    isActive,
  };
}

/**
 * Customers never get a browse-all list: `scope=active` returns mechanics
 * active in their area, `scope=favorites` (default) returns their saved
 * mechanics. Other roles keep the previous full list.
 */
router.get("/mechanics", authenticate, async (req: AuthRequest, res): Promise<void> => {
  const { jobType, scope } = req.query as { jobType?: string; scope?: string };
  const isCustomer = req.userRole === "customer";
  if (scope != null && scope !== "active" && scope !== "favorites") {
    res.status(400).json({ error: "scope must be active or favorites" }); return;
  }

  const myFavs = isCustomer
    ? new Set((await db.select().from(favoritesTable).where(eq(favoritesTable.customerId, req.userId!)))
        .map((f) => f.mechanicId))
    : new Set<number>();

  const mechanics = await db.select().from(usersTable)
    .where(and(eq(usersTable.role, "mechanic"), eq(usersTable.status, "active")));

  // For detailing, only include detailers; for other types, exclude detailer-tier
  const byType = jobType
    ? mechanics.filter((m) => jobType === "detailing"
        ? m.mechanicTier === "detailer"
        : m.mechanicTier !== "detailer")
    : mechanics;

  let customerLoc: { lat: number | null; lng: number | null } | null = null;
  if (isCustomer) {
    const [me] = await db.select({ lat: usersTable.homeLat, lng: usersTable.homeLng })
      .from(usersTable).where(eq(usersTable.id, req.userId!));
    customerLoc = { lat: me?.lat ?? null, lng: me?.lng ?? null };
  }
  const active = await activeFlags(byType, customerLoc);

  const effectiveScope = isCustomer ? (scope ?? "favorites") : scope;
  const filtered = effectiveScope === "active"
    ? byType.filter((m) => active.get(m.id))
    : effectiveScope === "favorites"
      ? byType.filter((m) => myFavs.has(m.id))
      : byType;

  const out = await Promise.all(filtered.map((m) => summarize(m, myFavs.has(m.id), active.get(m.id) ?? false)));
  // Sort: active first, then favorites, then rating desc, then completedJobs desc
  out.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
    const ar = a.averageRating ?? 0; const br = b.averageRating ?? 0;
    if (br !== ar) return br - ar;
    return b.completedJobs - a.completedJobs;
  });
  res.json(out);
});

function availabilityBody(since: Date | null | undefined) {
  const exp = availableNowExpiresAt(since);
  const on = exp != null && exp.getTime() > Date.now();
  return { available: on, since: on ? since! : null, expiresAt: on ? exp : null };
}

router.get("/mechanics/me/availability", authenticate, requireActiveMechanic, async (req: AuthRequest, res): Promise<void> => {
  const [me] = await db.select({ since: usersTable.availableNowSince }).from(usersTable).where(eq(usersTable.id, req.userId!));
  res.json(availabilityBody(me?.since));
});

router.put("/mechanics/me/availability", authenticate, requireActiveMechanic, async (req: AuthRequest, res): Promise<void> => {
  const available = (req.body ?? {}).available;
  if (typeof available !== "boolean") { res.status(400).json({ error: "available must be true or false" }); return; }
  const since = available ? new Date() : null;
  await db.update(usersTable).set({ availableNowSince: since }).where(eq(usersTable.id, req.userId!));
  res.json(availabilityBody(since));
});

/**
 * Privacy-safe mechanic page. Reviews carry no reviewer identity (except an
 * `isMine` flag), recent jobs show only service + date, and the vehicle is
 * shown only on jobs the caller themselves booked.
 */
router.get("/mechanics/:mechanicId/profile", authenticate, async (req: AuthRequest, res): Promise<void> => {
  const mechanicId = parseInt(String(req.params.mechanicId), 10);
  if (isNaN(mechanicId)) { res.status(400).json({ error: "Invalid mechanic id" }); return; }
  const [m] = await db.select().from(usersTable)
    .where(and(eq(usersTable.id, mechanicId), eq(usersTable.role, "mechanic")));
  if (!m || m.status !== "active") { res.status(404).json({ error: "Mechanic not found" }); return; }

  const isCustomer = req.userRole === "customer";
  const [fav] = isCustomer
    ? await db.select().from(favoritesTable)
        .where(and(eq(favoritesTable.customerId, req.userId!), eq(favoritesTable.mechanicId, mechanicId)))
    : [];
  let customerLoc: { lat: number | null; lng: number | null } | null = null;
  if (isCustomer) {
    const [me] = await db.select({ lat: usersTable.homeLat, lng: usersTable.homeLng })
      .from(usersTable).where(eq(usersTable.id, req.userId!));
    customerLoc = { lat: me?.lat ?? null, lng: me?.lng ?? null };
  }
  const active = await activeFlags([m], customerLoc);
  const mechanic = await summarize(m, !!fav, active.get(m.id) ?? false);

  const rated = await db.select().from(jobsTable)
    .where(and(eq(jobsTable.mechanicId, mechanicId), isNotNull(jobsTable.rating)))
    .orderBy(desc(jobsTable.completedAt))
    .limit(30);
  const reviews = rated.map((j) => ({
    jobId: j.id,
    rating: j.rating!,
    text: j.mechanicReviewText ?? j.ratingNote ?? null,
    isMine: j.customerId === req.userId,
    createdAt: j.completedAt ?? j.createdAt,
  }));

  const serviceNameFor = (j: typeof jobsTable.$inferSelect) => findServiceBySlug(j.serviceSlug)?.name ?? null;

  const recent = await db.select().from(jobsTable)
    .where(and(eq(jobsTable.mechanicId, mechanicId), inArray(jobsTable.status, ["COMPLETED", "PAID"])))
    .orderBy(desc(jobsTable.completedAt))
    .limit(10);
  const recentJobs = recent.map((j) => ({
    jobId: j.id,
    jobType: j.jobType,
    serviceName: serviceNameFor(j),
    vehicle: null,
    status: j.status,
    rating: j.rating ?? null,
    date: j.completedAt ?? j.createdAt,
  }));

  const mine = await db.select({ job: jobsTable, vehicle: vehiclesTable })
    .from(jobsTable)
    .leftJoin(vehiclesTable, eq(vehiclesTable.id, jobsTable.vehicleId))
    .where(and(eq(jobsTable.mechanicId, mechanicId), eq(jobsTable.customerId, req.userId!)))
    .orderBy(desc(jobsTable.createdAt))
    .limit(50);
  const historyWithMe = mine.map(({ job: j, vehicle: v }) => ({
    jobId: j.id,
    jobType: j.jobType,
    serviceName: serviceNameFor(j),
    vehicle: v ? `${v.year} ${v.make} ${v.model}` : null,
    status: j.status,
    rating: j.rating ?? null,
    date: j.completedAt ?? j.createdAt,
  }));

  res.json({ mechanic, reviews, recentJobs, historyWithMe });
});

router.get("/mechanics/:mechanicId/reviews", authenticate, async (req: AuthRequest, res): Promise<void> => {
  const mechanicId = parseInt(String(req.params.mechanicId), 10);
  if (isNaN(mechanicId)) { res.status(400).json({ error: "Invalid mechanic id" }); return; }
  const rows = await db.select().from(jobsTable)
    .where(and(eq(jobsTable.mechanicId, mechanicId), isNotNull(jobsTable.rating)))
    .orderBy(desc(jobsTable.completedAt));
  // Only admins and the reviewed mechanic see who wrote each review; other
  // callers never receive another customer's identity.
  const canSeeIdentity = req.userRole === "admin" || req.userId === mechanicId;
  const reviews = await Promise.all(rows.map(async (j) => {
    const own = j.customerId === req.userId;
    const [reviewer] = canSeeIdentity || own
      ? await db.select().from(usersTable).where(eq(usersTable.id, j.customerId))
      : [];
    return {
      jobId: j.id,
      rating: j.rating!,
      text: j.mechanicReviewText ?? j.ratingNote ?? null,
      reviewerId: canSeeIdentity || own ? j.customerId : 0,
      reviewerName: canSeeIdentity || own ? (reviewer?.name ?? "Customer") : "Customer",
      createdAt: j.completedAt ?? j.createdAt,
    };
  }));
  res.json(reviews);
});

router.get("/me/reviews", authenticate, async (req: AuthRequest, res): Promise<void> => {
  // Mechanic: reviews from customers (rating + mechanicReviewText)
  // Customer: reviews from mechanics (customerRating + customerReviewText)
  const userId = req.userId!;
  if (req.userRole === "mechanic") {
    const rows = await db.select().from(jobsTable)
      .where(and(eq(jobsTable.mechanicId, userId), isNotNull(jobsTable.rating)))
      .orderBy(desc(jobsTable.completedAt));
    const reviews = await Promise.all(rows.map(async (j) => {
      const [u] = await db.select().from(usersTable).where(eq(usersTable.id, j.customerId));
      return {
        jobId: j.id, rating: j.rating!,
        text: j.mechanicReviewText ?? j.ratingNote ?? null,
        reviewerId: j.customerId, reviewerName: u?.name ?? "Customer",
        createdAt: j.completedAt ?? j.createdAt,
      };
    }));
    res.json(reviews); return;
  }
  if (req.userRole === "customer") {
    const rows = await db.select().from(jobsTable)
      .where(and(eq(jobsTable.customerId, userId), isNotNull(jobsTable.customerRating)))
      .orderBy(desc(jobsTable.completedAt));
    const reviews = await Promise.all(rows.map(async (j) => {
      const [u] = j.mechanicId
        ? await db.select().from(usersTable).where(eq(usersTable.id, j.mechanicId))
        : [null];
      return {
        jobId: j.id, rating: j.customerRating!,
        text: j.customerReviewText ?? null,
        reviewerId: j.mechanicId ?? 0, reviewerName: u?.name ?? "Mechanic",
        createdAt: j.completedAt ?? j.createdAt,
      };
    }));
    res.json(reviews); return;
  }
  res.json([]);
});

export default router;
