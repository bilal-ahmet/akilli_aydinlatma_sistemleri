import { NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { fail } from "@/lib/api/respond";
import { authorizeDevice } from "@/lib/auth/guard";
import { loadLatestTelemetry } from "@/lib/d4iTelemetry";
import { toFixtureIdentity } from "@/lib/daliIdentity";
import { TELEMETRY_STALE_MS } from "@/lib/deviceWindows";
import type { D4iSnapshot, DaliProductInfo, FixtureIdentity, StaleTelemetry } from "@/app/_lib/types";

export const runtime = "nodejs";

/**
 * GET /api/devices/:deviceId/telemetry → kayıtlı her armatürün son D4i raporu.
 *
 * - Yalnızca `fixtures`'ta kayıtlı kanallar döner: silinmiş armatürün eski
 *   telemetrisi `d4i_telemetry`'de (raporlar için) kalır ama panelde görünmez.
 *   Cihaz o adresi yeniden raporlarsa `upsertFixture` kaydı geri açar.
 * - Son paket kısmiyse (arıza başı/sonu) eksik alanlar son bilinen değerlerle
 *   doldurulur; `filledFrom` en eski kaynağın zamanıdır (lib/d4iMerge.ts).
 * - `identity`: sürücü kimliği (0x09 dali_identity) + yerel katalogdaki
 *   marka/model (`dali_products`) + sürücü değişimi.
 * - Son raporu `TELEMETRY_STALE_MS`'ten (7 gün) eski armatürün ölçümleri
 *   `data`'ya girmez; `stale`'de yalnızca son rapor zamanı döner. Yeni rapor
 *   gelince kendiliğinden `data`'ya geri döner.
 *
 * Yanıt: `{ ok, data: D4iSnapshot[], stale: StaleTelemetry[] }` — `data`'nın
 * şekli değişmedi (mobil), `stale` ve `filledFrom` ek alandır.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ deviceId: string }> },
) {
  const { deviceId } = await params;
  const ctx = await authorizeDevice(req, deviceId, "read");
  if (ctx instanceof Response) return ctx;
  try {
    const fixtureRows = await db
      .select({
        channel: schema.fixtures.channel,
        identity: schema.fixtures.identity,
        identityAt: schema.fixtures.identityAt,
        previousSerial: schema.fixtures.previousSerial,
        driverChangedAt: schema.fixtures.driverChangedAt,
      })
      .from(schema.fixtures)
      .where(eq(schema.fixtures.deviceId, deviceId));
    const [latest, identities] = await Promise.all([
      loadLatestTelemetry(deviceId, new Set(fixtureRows.map((f) => f.channel))),
      loadIdentities(fixtureRows),
    ]);

    // Hiç raporu olmayan armatür (elle eklenmiş / D4i'siz) eskisi gibi listelenmez.
    const cutoff = Date.now() - TELEMETRY_STALE_MS;
    const fresh: D4iSnapshot[] = [];
    const stale: StaleTelemetry[] = [];
    for (const { latest: r, snapshot } of latest) {
      if (r.recordedAt && r.recordedAt.getTime() < cutoff) {
        stale.push({ channel: r.channel, lastReportAt: r.recordedAt.toISOString() });
      } else {
        fresh.push({ ...snapshot, identity: identities.get(r.channel) ?? null });
      }
    }
    return respond(fresh, stale);
  } catch (err) {
    return fail("Telemetri okunamadı", 500, String(err));
  }
}

/** Kanal → sürücü kimliği; GTIN'ler yerel katalogdan tek sorguda eşlenir. */
async function loadIdentities(
  rows: Array<{
    channel: number;
    identity: unknown;
    identityAt: Date | null;
    previousSerial: string | null;
    driverChangedAt: Date | null;
  }>,
): Promise<Map<number, FixtureIdentity>> {
  const withId = rows.filter((r) => r.identity);
  const gtins = [
    ...new Set(
      withId
        .map((r) => (r.identity as { gtin?: unknown }).gtin)
        .filter((g): g is string => typeof g === "string" && g.length > 0),
    ),
  ];
  const products = new Map<string, DaliProductInfo>();
  if (gtins.length > 0) {
    const found = await db
      .select()
      .from(schema.daliProducts)
      .where(inArray(schema.daliProducts.gtin, gtins));
    for (const p of found) {
      products.set(p.gtin, { brand: p.brand, model: p.model, partNumber: p.partNumber });
    }
  }
  const out = new Map<number, FixtureIdentity>();
  for (const r of withId) {
    const gtin = (r.identity as { gtin?: unknown }).gtin;
    const id = toFixtureIdentity(r, typeof gtin === "string" ? (products.get(gtin) ?? null) : null);
    if (id) out.set(r.channel, id);
  }
  return out;
}

/** `ok()` zarfı + ek `stale` alanı. */
function respond(data: D4iSnapshot[], stale: StaleTelemetry[]) {
  return NextResponse.json({ ok: true, data, stale });
}
