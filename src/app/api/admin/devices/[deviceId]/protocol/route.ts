import { fail, ok } from "@/lib/api/respond";
import { authorizeAdmin } from "@/lib/auth/guard";
import { normalizeMac } from "@/lib/mac";
import { getTenancy } from "@/lib/tenancy";
import { binProtoDevice } from "@/lib/binUplink";

export const runtime = "nodejs";

/**
 * GET /api/admin/devices/:mac/protocol — tek cihazın binary protokol durumu
 * (bellek içi, sunucu açılışından beri): son geçerli paket, son ret ve nedeni,
 * JSON gönderiyorsa (eski firmware) o kayıt. Cihaz Bakım sekmesi (admin) okur.
 */
export async function GET(req: Request, { params }: { params: Promise<{ deviceId: string }> }) {
  const user = await authorizeAdmin(req);
  if (user instanceof Response) return user;

  const { deviceId } = await params;
  const mac = normalizeMac(deviceId);
  if (!mac) return fail("Geçersiz MAC", 400);
  return ok(binProtoDevice(mac, await getTenancy()));
}
