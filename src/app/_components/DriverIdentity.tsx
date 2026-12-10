"use client";

import { useState } from "react";
import type { FixtureIdentity } from "@/app/_lib/types";
import { formatDateTime } from "@/lib/dateFormat";
import {
  DT6_FEATURES,
  DT6_GEAR_TYPE,
  DT6_OPERATING_MODE,
  DT6_POSSIBLE_MODES,
  daliAllianceUrl,
  dimmingCurveText,
  dt6MaskText,
  fastFadeText,
} from "@/lib/daliIdentity";

/** Sürücü değişimi bu kadar yeniyse armatür kartında ayrıca vurgulanır. */
const RECENT_CHANGE_MS = 30 * 86_400_000;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-0.5 py-1">
      <dt className="w-40 shrink-0 text-xs text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 break-all text-xs text-text">{children}</dd>
    </div>
  );
}

/**
 * Armatürün sürücü kimliği (binary 0x09 dali_identity): marka/model (yerel
 * katalog), ürün kodu (GTIN) + DALI Alliance bağlantısı, seri no, sürümler,
 * sürücü değişimi. Admin ek olarak DT6 (IEC 62386-207) ayrıntılarını görür ve
 * GTIN'i katalogda marka/modelle eşleştirebilir.
 *
 * Marka/model sitenin veritabanından otomatik çekilmez (robots.txt + kullanım
 * şartları); bağlantıyı kullanıcı açar, admin bir kez kataloğa girer.
 */
export function DriverIdentity({
  identity,
  technical,
  now,
  onCatalogSaved,
}: {
  identity: FixtureIdentity;
  technical: boolean;
  now: number | null;
  onCatalogSaved: () => void;
}) {
  const p = identity.product;
  const dt6 = identity.dt6;
  const recentChange =
    identity.driverChangedAt && now !== null && now - Date.parse(identity.driverChangedAt) < RECENT_CHANGE_MS;
  const title = technical ? "Sürücü kimliği" : "Sürücü ünitesi bilgileri";
  const headline = p ? `${p.brand} · ${p.model}` : identity.gtin ? `Ürün kodu ${identity.gtin}` : null;

  return (
    <details className="mt-2.5 border-t border-border pt-2">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold uppercase tracking-wide text-muted transition-colors hover:text-text">
        <span>
          <span className="mr-1 inline-block">▸</span>
          {title}
        </span>
        {headline ? <span className="font-normal normal-case tracking-normal text-text">{headline}</span> : null}
        {recentChange ? (
          <span className="rounded-md bg-warn/15 px-2 py-0.5 font-semibold normal-case tracking-normal text-warn">
            {technical ? "sürücü değişti" : "sürücü ünitesi değişti"}
          </span>
        ) : null}
      </summary>

      <dl className="mt-1.5 divide-y divide-border/60">
        <Row label="Marka / model">
          {p ? (
            <>
              {p.brand} · {p.model}
              {p.partNumber ? <span className="text-muted"> ({p.partNumber})</span> : null}
            </>
          ) : identity.gtin ? (
            <span className="text-muted">
              {technical ? "Katalogda kayıtlı değil" : "Bilgi girilmemiş; ürün kaydından bakılabilir"}
            </span>
          ) : null}
        </Row>
        <Row label={technical ? "GTIN" : "Ürün kodu"}>
          {identity.gtin ? (
            <>
              <span className="font-mono">{identity.gtin}</span>{" "}
              <a
                href={daliAllianceUrl(identity.gtin)}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 text-accent underline-offset-2 hover:underline"
              >
                {technical ? "DALI Alliance'ta görüntüle ↗" : "Ürün kaydını görüntüle ↗"}
              </a>
            </>
          ) : null}
        </Row>
        <Row label="Seri numarası">
          {identity.serial ? <span className="font-mono">{identity.serial}</span> : null}
        </Row>
        <Row label="Yazılım sürümü">{identity.fw}</Row>
        <Row label="Donanım sürümü">{identity.hw}</Row>
        <Row label={technical ? "Sürücü değişimi" : "Sürücü ünitesi değişimi"}>
          {identity.driverChangedAt ? (
            <>
              {formatDateTime(identity.driverChangedAt)}
              {identity.previousSerial ? (
                <span className="text-muted">
                  {" "}
                  — önceki seri no <span className="font-mono">{identity.previousSerial}</span>
                </span>
              ) : null}
            </>
          ) : null}
        </Row>
        {technical ? (
          <>
            <Row label="Son bellek bankı">{identity.lastBank !== null ? String(identity.lastBank) : null}</Row>
            <Row label="DT6 genişletilmiş sürüm">
              {dt6?.extendedVersion != null ? String(dt6.extendedVersion) : null}
            </Row>
            <Row label="Sürücü tipi (GEAR TYPE)">{dt6MaskText(dt6?.gearType ?? null, DT6_GEAR_TYPE)}</Row>
            <Row label="Olası çalışma modları">
              {dt6MaskText(dt6?.possibleOperatingModes ?? null, DT6_POSSIBLE_MODES)}
            </Row>
            <Row label="Etkin çalışma modu">
              {dt6MaskText(dt6?.operatingMode ?? null, DT6_OPERATING_MODE)}
            </Row>
            <Row label="Özellikler (FEATURES)">{dt6MaskText(dt6?.features ?? null, DT6_FEATURES)}</Row>
            <Row label="Kısma eğrisi">{dimmingCurveText(dt6?.dimmingCurve ?? null)}</Row>
            <Row label="Hızlı geçiş süresi">{fastFadeText(dt6?.fastFadeTime ?? null)}</Row>
            <Row label="En kısa hızlı geçiş">{fastFadeText(dt6?.minFastFadeTime ?? null)}</Row>
            <Row label="Kimlik okundu">
              {identity.readAt ? formatDateTime(identity.readAt, { seconds: true }) : null}
            </Row>
          </>
        ) : null}
      </dl>

      {technical && identity.gtin ? (
        <CatalogEditor gtin={identity.gtin} product={p} onSaved={onCatalogSaved} />
      ) : null}
    </details>
  );
}

/** Admin: GTIN → marka/model kaydı (yerel katalog, `PUT /api/admin/dali-products/:gtin`). */
function CatalogEditor({
  gtin,
  product,
  onSaved,
}: {
  gtin: string;
  product: FixtureIdentity["product"];
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [brand, setBrand] = useState(product?.brand ?? "");
  const [model, setModel] = useState(product?.model ?? "");
  const [partNumber, setPartNumber] = useState(product?.partNumber ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn-line mt-2 h-8 px-3 text-[13px]">
        {product ? "Marka / modeli düzenle" : "Marka / model ekle"}
      </button>
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/dali-products/${encodeURIComponent(gtin)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ brand, model, partNumber: partNumber || null }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `Kaydedilemedi (${res.status})`);
      setOpen(false);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-2 space-y-2 rounded-lg border border-border bg-panel/40 p-3">
      <p className="text-xs text-muted">
        GTIN <span className="font-mono">{gtin}</span> için DALI Alliance kaydındaki bilgiyi girin; aynı
        sürücüyü kullanan bütün armatürlerde görünür.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <input className="field" placeholder="Marka" value={brand} onChange={(e) => setBrand(e.target.value)} maxLength={100} required />
        <input className="field" placeholder="Model" value={model} onChange={(e) => setModel(e.target.value)} maxLength={150} required />
        <input
          className="field"
          placeholder="Parça no (isteğe bağlı)"
          value={partNumber}
          onChange={(e) => setPartNumber(e.target.value)}
          maxLength={60}
        />
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-glow h-8 px-4 text-[13px]">
          {busy ? "Kaydediliyor…" : "Kaydet"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn-line h-8 px-3 text-[13px]">
          Vazgeç
        </button>
      </div>
    </form>
  );
}
