import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { ok, fail } from "@/lib/api/respond";
import { authorizeAdmin } from "@/lib/auth/guard";
import { audit } from "@/lib/audit";
import { GTIN_RE } from "@/lib/daliIdentity";

export const runtime = "nodejs";

type Params = { params: Promise<{ gtin: string }> };

const bodySchema = z.object({
  brand: z.string().trim().min(1, "Marka gerekli").max(100),
  model: z.string().trim().min(1, "Model gerekli").max(150),
  partNumber: z.string().trim().max(60).optional().nullable(),
});

/** PUT /api/admin/dali-products/:gtin { brand, model, partNumber? } — ekle ya da güncelle. */
export async function PUT(req: Request, { params }: Params) {
  const user = await authorizeAdmin(req);
  if (user instanceof Response) return user;
  const { gtin } = await params;
  if (!GTIN_RE.test(gtin)) return fail("GTIN 8-14 haneli bir sayı olmalı", 422);

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Geçersiz veri", 422);
  const values = {
    brand: parsed.data.brand,
    model: parsed.data.model,
    partNumber: parsed.data.partNumber || null,
    updatedAt: new Date(),
    updatedBy: user.id,
  };
  await db
    .insert(schema.daliProducts)
    .values({ gtin, ...values })
    .onConflictDoUpdate({ target: schema.daliProducts.gtin, set: values });
  await audit({
    req,
    user,
    action: "dali_product.upsert",
    target: gtin,
    detail: { brand: values.brand, model: values.model, partNumber: values.partNumber },
  });
  return ok({ gtin, brand: values.brand, model: values.model, partNumber: values.partNumber });
}

/** DELETE /api/admin/dali-products/:gtin */
export async function DELETE(req: Request, { params }: Params) {
  const user = await authorizeAdmin(req);
  if (user instanceof Response) return user;
  const { gtin } = await params;
  const deleted = await db
    .delete(schema.daliProducts)
    .where(eq(schema.daliProducts.gtin, gtin))
    .returning({ gtin: schema.daliProducts.gtin });
  if (deleted.length === 0) return fail("Katalogda yok", 404);
  await audit({ req, user, action: "dali_product.delete", target: gtin });
  return ok({ gtin });
}
