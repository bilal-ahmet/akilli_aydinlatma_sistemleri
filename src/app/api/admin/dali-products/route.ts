import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ok } from "@/lib/api/respond";
import { authorizeAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";

/**
 * GET /api/admin/dali-products → yerel sürücü ürün kataloğu (GTIN → marka/model).
 * Ürün bilgisi herkese açık veri; katalog müşteriden bağımsızdır, yalnızca
 * admin yönetir (bkz. lib/daliIdentity.ts — DALI Alliance otomatik çekilmez).
 */
export async function GET(req: Request) {
  const user = await authorizeAdmin(req);
  if (user instanceof Response) return user;
  const rows = await db.select().from(schema.daliProducts).orderBy(asc(schema.daliProducts.brand));
  return ok(
    rows.map((r) => ({
      gtin: r.gtin,
      brand: r.brand,
      model: r.model,
      partNumber: r.partNumber,
      updatedAt: r.updatedAt.toISOString(),
    })),
  );
}
