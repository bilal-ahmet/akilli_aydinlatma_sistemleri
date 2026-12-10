import { and, desc, eq, gt, gte, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { toD4iSnapshot } from "@/lib/adapters";
import { d4iColumns, foldRows, type FoldResult } from "@/lib/d4iMerge";
import { d4iPeriodicSchema } from "@/types/lighting";
import { TELEMETRY_STALE_MS } from "@/lib/deviceWindows";
import type { D4iRaw, D4iSnapshot } from "@/app/_lib/types";

/**
 * Kanal başına en güncel satırı bulmak için taranan son satır sayısı. Sık
 * rapor veren kanalların hepsi bu pencerede bulunur; bulunamayan (seyrek ya
 * da susmuş) kayıtlı kanal için ayrıca tek satırlık sorgu yapılır.
 */
const SCAN_LIMIT = 200;
/** Taramada tam rapora ulaşılamayan kanalda tam rapordan bu yana okunacak en fazla satır. */
const FILL_LIMIT = 100;

type Row = typeof schema.d4iTelemetry.$inferSelect;

export interface LatestTelemetry {
  channel: number;
  /** Kanalın son satırı (gerçek paket) — tazelik bundan karar verir. */
  latest: Row;
  /** Eksik alanları son bilinen değerlerle tamamlanmış görünüm. */
  snapshot: D4iSnapshot;
}

/**
 * Verilen kanalların son D4i raporu, kısmi paketler (arıza başı/sonu) son
 * bilinen değerlerle tamamlanmış olarak (`lib/d4iMerge.ts`). Hiç raporu olmayan
 * kanal dönmez. Sonuç kanala göre sıralıdır.
 */
export async function loadLatestTelemetry(
  deviceId: string,
  channels: Set<number>,
): Promise<LatestTelemetry[]> {
  if (channels.size === 0) return [];
  const recent = await db
    .select()
    .from(schema.d4iTelemetry)
    .where(eq(schema.d4iTelemetry.deviceId, deviceId))
    .orderBy(desc(schema.d4iTelemetry.recordedAt))
    .limit(SCAN_LIMIT);

  // Satırlar yeniden eskiye sıralı.
  const byChannel = new Map<number, Row[]>();
  for (const r of recent) {
    if (!channels.has(r.channel)) continue;
    const list = byChannel.get(r.channel);
    if (list) list.push(r);
    else byChannel.set(r.channel, [r]);
  }

  const cutoff = Date.now() - TELEMETRY_STALE_MS;
  const out = await Promise.all(
    [...channels].map(async (ch): Promise<LatestTelemetry | null> => {
      let rows = byChannel.get(ch) ?? [];
      // Taramada çıkmayan kayıtlı kanal: seyrek rapor veren ya da susmuş.
      if (rows.length === 0) rows = await channelRows(deviceId, ch, 1);
      const latest = rows[0];
      if (!latest) return null;

      let fold = foldRows(rows);
      const fresh = !latest.recordedAt || latest.recordedAt.getTime() >= cutoff;
      if (!fold.complete && fresh) {
        const more = await rowsSinceFullReport(deviceId, ch, cutoff);
        if (more.length > rows.length) fold = foldRows(more);
      }
      return { channel: ch, latest, snapshot: mergedSnapshot(latest, fold) };
    }),
  );
  return out.filter((x): x is LatestTelemetry => x !== null).sort((a, b) => a.channel - b.channel);
}

function channelRows(deviceId: string, ch: number, limit: number): Promise<Row[]> {
  return db
    .select()
    .from(schema.d4iTelemetry)
    .where(and(eq(schema.d4iTelemetry.deviceId, deviceId), eq(schema.d4iTelemetry.channel, ch)))
    .orderBy(desc(schema.d4iTelemetry.recordedAt))
    .limit(limit);
}

/** Kanalın son tam raporu ve sonrasındaki satırlar (yeniden eskiye, en fazla FILL_LIMIT). */
async function rowsSinceFullReport(deviceId: string, ch: number, cutoff: number): Promise<Row[]> {
  const t = schema.d4iTelemetry;
  const [full] = await db
    .select({ recordedAt: t.recordedAt })
    .from(t)
    .where(
      and(
        eq(t.deviceId, deviceId),
        eq(t.channel, ch),
        eq(t.online, true),
        isNotNull(t.actualLevel),
        gt(t.recordedAt, new Date(cutoff)),
      ),
    )
    .orderBy(desc(t.recordedAt))
    .limit(1);
  if (!full?.recordedAt) return [];
  return db
    .select()
    .from(t)
    .where(and(eq(t.deviceId, deviceId), eq(t.channel, ch), gte(t.recordedAt, full.recordedAt)))
    .orderBy(desc(t.recordedAt))
    .limit(FILL_LIMIT);
}

/**
 * Son satırın görünümü; eksik alanlar birleştirilmiş paketten. Zaman, çevrimiçi
 * durumu ve durum baytı son paketindir.
 */
function mergedSnapshot(latest: Row, fold: FoldResult): D4iSnapshot {
  const base = toD4iSnapshot(latest);
  if (!fold.filledFrom) return { ...base, filledFrom: null };
  const parsed = d4iPeriodicSchema.safeParse(fold.raw);
  if (!parsed.success) return { ...base, filledFrom: null };
  const c = d4iColumns(parsed.data);
  return {
    ...base,
    actualLevel: c.actualLevel,
    minLevel: c.minLevel,
    maxLevel: c.maxLevel,
    physicalMinLevel: c.physicalMinLevel,
    lampFailure: c.lampFailure,
    lampPowerOn: c.lampPowerOn,
    controlGearPresent: c.controlGearPresent,
    energyWh: c.energyWh,
    powerW: c.powerW,
    driverTemperatureC: c.driverTemperatureC,
    driverVoltageV: c.driverVoltageV,
    driverOperatingTimeS: c.driverOperatingTimeS,
    ledTemperatureC: c.ledTemperatureC,
    ledVoltageV: c.ledVoltageV,
    ledCurrentA: c.ledCurrentA,
    raw: fold.raw as D4iRaw,
    filledFrom: fold.filledFrom.toISOString(),
  };
}
