import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { toCommissionView } from "@/lib/adapters";
import { fail, ok } from "@/lib/api/respond";
import { authorizeDevice } from "@/lib/auth/guard";

export const runtime = "nodejs";

/**
 * GET /api/devices/:mac/commission — cihazın son DALI taraması sonucu
 * (`devices.last_commission`, binary commission_result). Hiç sonuç yoksa
 * `data: null`. Yalnızca cihaz Bakım sekmesi açılınca istenir; sonraki
 * sonuçlar SSE `kind:"commission"` ile gelir. Cihaz listesine bilerek
 * konmadı: o yanıt 30 sn'de bir yenilenir, bu veri tek sekmede gerekir.
 */
export async function GET(req: Request, { params }: { params: Promise<{ deviceId: string }> }) {
  const { deviceId } = await params;
  const ctx = await authorizeDevice(req, deviceId, "read");
  if (ctx instanceof Response) return ctx;
  try {
    const [row] = await db
      .select({ raw: schema.devices.lastCommission, at: schema.devices.lastCommissionAt })
      .from(schema.devices)
      .where(eq(schema.devices.deviceId, deviceId))
      .limit(1);
    return ok(row ? toCommissionView(row.raw, row.at) : null);
  } catch (err) {
    console.error("[api] tarama sonucu okunamadı:", err instanceof Error ? err.message : err);
    return fail("Tarama sonucu okunamadı", 500);
  }
}
