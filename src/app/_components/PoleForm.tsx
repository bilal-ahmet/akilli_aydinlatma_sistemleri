"use client";

import { useCallback, useState } from "react";
import type { PoleView } from "@/app/_lib/types";
import { useLighting } from "@/app/_lib/lighting";
import { useTechnical } from "@/app/_lib/panel";
import { deviceName } from "@/app/_lib/format";
import { inTurkey, parseCoordinatePair } from "@/app/_lib/poles";
import type { PoleLocationSource } from "@/types/lighting";
import { nextPoleCode } from "@/app/_lib/poleCode";
import { Modal } from "./Modal";
import { PoleLocationPicker } from "./PoleLocationPicker";

const coordFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6, useGrouping: false });

function formatPair(lat: number | null, lng: number | null): string {
  return lat !== null && lng !== null ? `${coordFmt.format(lat)}, ${coordFmt.format(lng)}` : "";
}

/**
 * Yeni direk / direk düzenleme.
 *
 * - Numara: yeni direkte bölgede kalınan numaranın sıradakisi önerilir
 *   (`nextPoleCode`); kullanıcı değiştirmediyse bölge değişince yenilenir.
 * - Konum iki yolla: "Haritadan seç" (yer ara → haritada tıkla / sürükle,
 *   `PoleLocationPicker`) ya da "Koordinat gir" (tek alanda "enlem, boylam",
 *   Google Maps'ten kopyalanan biçim). "Konumumu kullan" sahadaki tarayıcının
 *   GPS'ini alır; haritadan gelince (`initialLocation`) dolu açılır.
 * Cihaz seçimi yalnızca seçili bölgedeki boş cihazları listeler (bir direkte
 * tek cihaz, cihaz ile direk aynı bölgede).
 *
 * Parent `key` ile yeniden mount eder (açılışta taze state).
 */
const seg = (on: boolean) =>
  `inline-flex h-8 cursor-pointer items-center rounded-[8px] px-3 text-[12.5px] transition-colors ${
    on ? "bg-panel font-semibold text-text shadow-[0_1px_3px_rgba(0,0,0,.12)]" : "text-ink-2 hover:text-text"
  }`;

export function PoleDialog({
  pole,
  zoneSlug: presetZone,
  initialLocation,
  onClose,
  onSaved,
}: {
  /** Verilirse düzenleme modu. */
  pole?: PoleView;
  zoneSlug?: string;
  /** Haritaya tıklanarak açıldıysa nokta. */
  initialLocation?: { lat: number; lng: number };
  onClose: () => void;
  onSaved?: (pole: PoleView) => void;
}) {
  const { zones, devices, poles, createPole, updatePole } = useLighting();
  const technical = useTechnical();
  const [zoneSlug, setZoneSlug] = useState(pole?.zoneSlug ?? presetZone ?? zones[0]?.id ?? "");
  const suggestCode = (zone: string) =>
    nextPoleCode(
      poles.filter((p) => p.zoneSlug === zone).map((p) => p.code),
      poles.map((p) => p.code),
    ) ?? "";
  const [code, setCode] = useState(() => pole?.code ?? suggestCode(zoneSlug));
  /** Önerilen numara mı (kullanıcı dokunmadı)? Bölge değişince yenilenir. */
  const [codeSuggested, setCodeSuggested] = useState(() => !pole && code !== "");
  const [locMode, setLocMode] = useState<"map" | "coords">("map");
  /** GPS konumu gelince haritayı oraya götürmek için sayaç. */
  const [recenter, setRecenter] = useState(0);
  const [name, setName] = useState(pole?.name ?? "");
  const [notes, setNotes] = useState(pole?.notes ?? "");
  const [coords, setCoords] = useState(
    initialLocation
      ? formatPair(initialLocation.lat, initialLocation.lng)
      : formatPair(pole?.lat ?? null, pole?.lng ?? null),
  );
  const [source, setSource] = useState<PoleLocationSource | null>(
    initialLocation ? "map" : ((pole?.locationSource as PoleLocationSource | null) ?? null),
  );
  const [accuracy, setAccuracy] = useState<number | null>(pole?.locationAccuracyM ?? null);
  const [deviceMac, setDeviceMac] = useState(pole?.deviceId ?? "");
  const [locating, setLocating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = coords.trim() ? parseCoordinatePair(coords) : null;
  const coordsInvalid = coords.trim() !== "" && parsed === null;
  const outside = parsed !== null && !inTurkey(parsed.lat, parsed.lng);
  const zoneChanged = pole ? zoneSlug !== pole.zoneSlug : false;

  // Bölgedeki boş cihazlar + bu direğin şu anki cihazı.
  const candidates = devices.filter(
    (d) => d.zoneSlug === zoneSlug && (!d.poleId || d.poleId === pole?.id),
  );
  // Bölge değişince önceki seçim yeni bölgede yoksa boşalt.
  const mac = candidates.some((d) => d.deviceId === deviceMac) ? deviceMac : "";

  const pickOnMap = useCallback((lat: number, lng: number) => {
    setCoords(formatPair(lat, lng));
    setSource("map");
    setAccuracy(null);
  }, []);

  function changeZone(next: string) {
    setZoneSlug(next);
    if (!pole && (codeSuggested || code.trim() === "")) {
      const suggested = suggestCode(next);
      setCode(suggested);
      setCodeSuggested(suggested !== "");
    }
  }

  const canSubmit = !submitting && zoneSlug !== "" && code.trim() !== "" && !coordsInvalid && !locating;

  function useMyLocation() {
    if (!("geolocation" in navigator)) {
      setError("Bu tarayıcı konum vermiyor.");
      return;
    }
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords(formatPair(pos.coords.latitude, pos.coords.longitude));
        setSource("gps");
        setAccuracy(Math.round(pos.coords.accuracy));
        setRecenter((n) => n + 1);
        setLocating(false);
      },
      () => {
        setError("Konum alınamadı. Tarayıcıda konum iznini kontrol edin.");
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    const lat = parsed?.lat ?? null;
    const lng = parsed?.lng ?? null;
    // Konum değişmediyse gönderilmez — kaynağı (GPS, içe aktarma) korunur.
    const locationChanged = !pole || lat !== pole.lat || lng !== pole.lng;
    const location = locationChanged
      ? {
          lat,
          lng,
          ...(parsed ? { locationSource: source ?? "manual" } : {}),
          ...(parsed && source === "gps" && accuracy !== null ? { locationAccuracyM: accuracy } : {}),
        }
      : {};
    const base = {
      zoneSlug,
      code: code.trim(),
      name: name.trim(),
      notes: notes.trim(),
      deviceMac: zoneChanged && pole?.deviceId ? "" : mac,
    };
    try {
      const saved = pole
        ? await updatePole(pole.id, { ...base, ...location })
        : await createPole({ ...base, lat, lng, ...location });
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bilinmeyen hata");
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={pole ? "Direği düzenle" : "Yeni direk"}
      size="lg"
      subtitle={pole ? pole.code : "Direği bir bölgeye ekleyin; konumu şimdi ya da sonra girebilirsiniz."}
      onSubmit={handleSubmit}
      footer={
        <>
          <button type="button" onClick={onClose} className="btn-line h-10 px-[18px] text-sm">
            İptal
          </button>
          <button type="submit" disabled={!canSubmit} className="btn-glow h-10 px-5 text-sm">
            {submitting ? "Kaydediliyor…" : pole ? "Kaydet" : "Direği ekle"}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-[18px]">
        {error ? (
          <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>
        ) : null}

        <div className="grid gap-[18px] sm:grid-cols-2">
          <div>
            <label className="field-label" htmlFor="pl-code">Direk numarası</label>
            <input
              id="pl-code"
              className="field"
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                setCodeSuggested(false);
              }}
              placeholder="Örn. K-104"
              autoFocus={!pole}
              maxLength={50}
            />
            {codeSuggested ? (
              <p className="mt-1.5 text-[12px] leading-normal text-muted">
                Bölgedeki son numaraya göre önerildi; değiştirebilirsiniz.
              </p>
            ) : null}
          </div>
          <div>
            <label className="field-label" htmlFor="pl-zone">Bölge</label>
            <select id="pl-zone" className="field" value={zoneSlug} onChange={(e) => changeZone(e.target.value)}>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </select>
          </div>
        </div>
        {zoneChanged && pole?.deviceId ? (
          <p className="-mt-2 rounded-[10px] bg-accent-soft px-3 py-2 text-[12.5px] leading-relaxed text-text">
            Bölge değişince direkteki cihaz direkten ayrılır; cihaz kendi bölgesinde kalır.
          </p>
        ) : null}

        <div>
          <label className="field-label" htmlFor="pl-name">
            Ad <span className="font-normal text-muted">(isteğe bağlı)</span>
          </label>
          <input
            id="pl-name"
            className="field"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Örn. Cami önü"
            maxLength={100}
          />
        </div>

        <div>
          <div className="mb-[7px] flex flex-wrap items-center justify-between gap-2">
            <span className="field-label !mb-0">
              Konum <span className="font-normal text-muted">(isteğe bağlı)</span>
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={useMyLocation}
                disabled={locating}
                className="text-[12.5px] font-medium text-accent hover:underline disabled:opacity-50"
              >
                {locating ? "Konum alınıyor…" : "Konumumu kullan"}
              </button>
              <div role="radiogroup" aria-label="Konum girişi" className="inline-flex gap-0.5 rounded-[10px] bg-panel-2 p-0.5">
                <button type="button" role="radio" aria-checked={locMode === "map"} onClick={() => setLocMode("map")} className={seg(locMode === "map")}>
                  Haritadan seç
                </button>
                <button type="button" role="radio" aria-checked={locMode === "coords"} onClick={() => setLocMode("coords")} className={seg(locMode === "coords")}>
                  Koordinat gir
                </button>
              </div>
            </div>
          </div>

          {locMode === "map" ? (
            <PoleLocationPicker
              zoneSlug={zoneSlug}
              value={parsed}
              onPick={pickOnMap}
              excludePoleId={pole?.id}
              recenter={recenter}
            />
          ) : (
            <input
              id="pl-coords"
              aria-label="Enlem, boylam"
              className="field font-mono"
              value={coords}
              onChange={(e) => {
                setCoords(e.target.value);
                setSource("manual");
                setAccuracy(null);
              }}
              placeholder="40.765400, 29.940800"
              spellCheck={false}
              inputMode="decimal"
            />
          )}

          <div className="mt-2 flex items-start justify-between gap-3">
            <p className={`text-[12.5px] leading-normal ${coordsInvalid || outside ? "text-danger" : "text-muted"}`}>
              {coordsInvalid
                ? "Konum anlaşılamadı. Enlem ve boylamı virgülle ayırarak yazın: 40.7654, 29.9408"
                : outside
                  ? "Bu konum Türkiye dışında görünüyor. Enlem ile boylamın yerini kontrol edin."
                  : source === "gps" && accuracy !== null && parsed
                    ? `Telefon konumu alındı (yaklaşık ${accuracy} m doğrulukla).${accuracy > 20 ? " Doğruluk düşük, direğin yanında tekrar deneyin." : ""}`
                    : locMode === "coords"
                      ? "Google Haritalar'da noktaya sağ tıklayıp kopyaladığınız değeri yapıştırabilirsiniz. Boş bırakılırsa konum sonra girilir."
                      : parsed
                        ? <>Seçilen konum: <span className="font-mono text-text">{coords}</span></>
                        : "Konum seçilmezse sonra girilebilir."}
            </p>
            {parsed ? (
              <button
                type="button"
                onClick={() => {
                  setCoords("");
                  setSource(null);
                  setAccuracy(null);
                }}
                className="shrink-0 text-[12.5px] font-medium text-muted hover:text-text hover:underline"
              >
                Konumu temizle
              </button>
            ) : null}
          </div>
        </div>

        <div>
          <label className="field-label" htmlFor="pl-device">
            Cihaz <span className="font-normal text-muted">(isteğe bağlı)</span>
          </label>
          <select id="pl-device" className="field" value={mac} onChange={(e) => setDeviceMac(e.target.value)}>
            <option value="">Cihaz atanmamış / cihaz eşleşmesi yok</option>
            {candidates.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {deviceName(d, technical)}
                {d.lampCount > 0 ? ` · ${d.lampCount} armatür` : ""}
              </option>
            ))}
          </select>
          <p className="mt-2 text-[12.5px] leading-normal text-muted">
            {candidates.length === 0
              ? "Bu bölgede direğe bağlanmamış cihaz yok."
              : "Direğin armatürleri bu cihazdan izlenir. Listede yalnızca bu bölgedeki boş cihazlar var."}
          </p>
        </div>

        <div>
          <label className="field-label" htmlFor="pl-notes">
            Not <span className="font-normal text-muted">(isteğe bağlı)</span>
          </label>
          <textarea
            id="pl-notes"
            className="field !h-20 py-2.5"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={1000}
          />
        </div>
      </div>
    </Modal>
  );
}
