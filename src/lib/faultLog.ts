import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { emitFaultEvent } from "@/lib/domainEvents";

/**
 * Arıza geçmişini (`fault_events`) güncel duruma göre senkronlar: yalnızca
 * DEĞİŞİMDE yazar — yeni görülen kod için satır açar, artık görülmeyen açık
 * satırı kapatır. Cihaz aynı arızayı 30 sn'de bir raporladığında tabloya
 * hiçbir şey yazılmaz.
 *
 * `channel: null` → cihaz seviyesi (komut hatası); o hedefteki açık kayıtlar
 * ayrı bir küme olarak yönetilir, lamba arızalarına dokunmaz.
 *
 * `keepOpen`: aktif listede olmadığı halde kapatılmayacak açık kodlar — kısmi
 * paket o bloğu taşımadığında (bkz. lib/d4iMerge.ts `carriedFaultFilter`).
 * Dönüş: senkron sonrası açık kodlar (aktif + korunan).
 *
 * Arıza açılış/kapanış alan olaylarının (`fault.opened` / `fault.resolved`)
 * TEK yayın noktası burasıdır (bkz. lib/domainEvents.ts) — yazım başarılı
 * olduktan sonra yayınlanır.
 */
export async function syncFaultEvents(
  deviceId: string,
  channel: number | null,
  active: Array<{ code: string; detail?: string }>,
  now: Date,
  opts?: { keepOpen?: (code: string) => boolean },
): Promise<string[]> {
  const scope = and(
    eq(schema.faultEvents.deviceId, deviceId),
    channel === null
      ? isNull(schema.faultEvents.channel)
      : eq(schema.faultEvents.channel, channel),
    isNull(schema.faultEvents.resolvedAt),
  );

  const open = await db
    .select({ id: schema.faultEvents.id, code: schema.faultEvents.code })
    .from(schema.faultEvents)
    .where(scope);

  const openCodes = new Set(open.map((r) => r.code));
  const activeCodes = new Set(active.map((a) => a.code));

  const toOpen = active.filter((a) => !openCodes.has(a.code));
  const opened =
    toOpen.length > 0
      ? await db
          .insert(schema.faultEvents)
          .values(
            toOpen.map((a) => ({
              deviceId,
              channel,
              code: a.code,
              detail: a.detail?.slice(0, 300) ?? null,
              startedAt: now,
            })),
          )
          .returning()
      : [];

  const kept = open.filter((r) => !activeCodes.has(r.code) && opts?.keepOpen?.(r.code));
  const keptIds = new Set(kept.map((r) => r.id));
  const toClose = open
    .filter((r) => !activeCodes.has(r.code) && !keptIds.has(r.id))
    .map((r) => r.id);
  const closed =
    toClose.length > 0
      ? await db
          .update(schema.faultEvents)
          .set({ resolvedAt: now })
          .where(inArray(schema.faultEvents.id, toClose))
          .returning()
      : [];

  for (const [type, rows] of [
    ["fault.opened", opened],
    ["fault.resolved", closed],
  ] as const) {
    for (const r of rows) {
      emitFaultEvent({
        type,
        id: r.id,
        deviceId: r.deviceId,
        channel: r.channel,
        code: r.code,
        detail: r.detail,
        startedAt: r.startedAt.toISOString(),
        resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
      });
    }
  }
  return [...activeCodes, ...new Set(kept.map((r) => r.code))];
}
