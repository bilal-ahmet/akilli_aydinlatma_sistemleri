import { z } from "zod";
import { ok, fail } from "@/lib/api/respond";
import { authorizePole, authorizeUser, authorizeZone } from "@/lib/auth/guard";
import { claimGoogleUsage, googleRoutesConfigured } from "@/lib/mapUsage";
import { autocomplete, cachedSuggestions, placeLocation, placesDisabled } from "@/lib/googlePlaces";
import { inTurkey } from "@/app/_lib/poles";
import { KOCAELI } from "@/lib/sun";

export const runtime = "nodejs";

const token = z.string().min(8).max(64).regex(/^[A-Za-z0-9-]+$/);

/**
 * Kapsam: var olan direk (`poleId`, yol tarifi; öncelik direğin konumu) ya da
 * bölge (`zoneSlug`, yeni direk formu; öncelik istemcinin verdiği `near`,
 * yoksa Kocaeli). Bölge kapsamı yazma yetkisi ister — izleyici direk eklemez,
 * kotayı da harcamaz.
 */
const scope = {
  poleId: z.string().uuid().optional(),
  zoneSlug: z.string().min(1).max(100).optional(),
  near: z.object({ lat: z.number(), lng: z.number() }).optional(),
  sessionToken: token,
};

const bodySchema = z
  .discriminatedUnion("action", [
    z.object({ action: z.literal("suggest"), input: z.string().trim().min(3).max(120), ...scope }),
    z.object({ action: z.literal("details"), placeId: z.string().min(1).max(300), ...scope }),
  ])
  .refine((b) => (b.poleId ? 1 : 0) + (b.zoneSlug ? 1 : 0) === 1, { message: "poleId ya da zoneSlug" });

// ── Kullanıcı başına hız sınırı (bellek içi): yazarken istek sık, 10 dk'da 120 ──
const WINDOW_MS = 10 * 60_000;
const MAX_PER_WINDOW = 120;
const hits = new Map<string, number[]>();

function rateLimited(userId: string): boolean {
  const now = Date.now();
  const list = (hits.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  const limited = list.length >= MAX_PER_WINDOW;
  if (!limited) list.push(now);
  hits.set(userId, list);
  return limited;
}

/**
 * POST /api/map/places — yol tarifinde adres önerisi (Google Places API (New),
 * sunucudan). İki işlem:
 *
 * - `{ action: "suggest", poleId | zoneSlug (+near), input, sessionToken }` →
 *   `{ provider: "google", suggestions: [{placeId, main, secondary}] }`
 * - `{ action: "details", poleId | zoneSlug, placeId, sessionToken }` →
 *   `{ provider: "google", place: {label, lat, lng} }` (oturumu bitirir)
 *
 * Kullanılamıyorsa (anahtar yok / Places kapalı / kota / hız sınırı / hata)
 * 200 `{ provider: "none", reason }` — istemci öneri listesini kapatır, adres
 * "Rotayı göster" ile Geocoding'e gider. OpenStreetMap haritasında çağrılmaz.
 * Yeni direk formunda (`zoneSlug`) da aynı uç kullanılır: yer seçilince
 * formdaki harita oraya gider, direğin yeri haritada işaretlenir.
 */
export async function POST(req: Request) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const user = await authorizeUser(req);
    if (user instanceof Response) return user;
    return fail("Geçersiz istek", 422, parsed.error.flatten());
  }
  const body = parsed.data;
  let userId: string;
  let near: { lat: number; lng: number };
  if (body.poleId) {
    const ctx = await authorizePole(req, body.poleId, "read");
    if (ctx instanceof Response) return ctx;
    const { lat, lng } = ctx.row;
    if (lat === null || lng === null) return fail("Direğin konumu girilmemiş", 422);
    userId = ctx.user.id;
    near = { lat, lng };
  } else {
    const ctx = await authorizeZone(req, body.zoneSlug!, "write");
    if (ctx instanceof Response) return ctx;
    userId = ctx.user.id;
    near =
      body.near && inTurkey(body.near.lat, body.near.lng)
        ? body.near
        : { lat: KOCAELI.lat, lng: KOCAELI.lon };
  }

  if (body.action === "suggest") {
    const cached = cachedSuggestions(body.input, near);
    if (cached) return ok({ provider: "google", suggestions: cached });
  }
  if (!googleRoutesConfigured()) return ok({ provider: "none", reason: "unconfigured" });
  if (placesDisabled()) return ok({ provider: "none", reason: "disabled" });
  if (rateLimited(userId)) return ok({ provider: "none", reason: "rate_limited" });
  if (!(await claimGoogleUsage("places"))) return ok({ provider: "none", reason: "quota" });

  if (body.action === "suggest") {
    const list = await autocomplete(body.input, near, body.sessionToken);
    if (!list) return ok({ provider: "none", reason: placesDisabled() ? "disabled" : "failed" });
    return ok({ provider: "google", suggestions: list });
  }

  const place = await placeLocation(body.placeId, body.sessionToken);
  if (!place) return ok({ provider: "none", reason: placesDisabled() ? "disabled" : "failed" });
  if (!inTurkey(place.lat, place.lng)) return fail("Seçilen yer hizmet alanının dışında", 422);
  return ok({ provider: "google", place });
}
