"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLighting } from "@/app/_lib/lighting";
import { useNow } from "@/app/_lib/useNow";
import { poleStateResolver } from "@/app/_lib/poles";
import type { MapPole } from "./PoleMap";
import { AddressAutocomplete } from "./AddressAutocomplete";

const PoleMap = dynamic(() => import("./PoleMap").then((m) => m.PoleMap), {
  ssr: false,
  loading: () => <div className="grid h-full place-items-center text-sm text-muted">Harita yükleniyor…</div>,
});

const PIN_ID = "__pole-pin";

/**
 * Direk formunda konumu haritadan seçme.
 *
 * Üstte yer arama (Google Places önerileri, "Sekapark" yazınca Google
 * Haritalar'daki sonuçlar): seçilen yere harita gider, kullanıcı direğin tam
 * yerine tıklar; işaret sürüklenerek düzeltilir. Haritada bölgenin diğer
 * direkleri de görünür (bölgede konumlu direk yoksa müşterinin bütün
 * direkleri). Arama yalnızca Google haritasında çalışır (Google kuralı:
 * Places sonucu Google dışı haritada gösterilmez); harita OpenStreetMap'e
 * düştüyse kutu kapanır, tıklayarak seçim çalışmaya devam eder.
 */
export function PoleLocationPicker({
  zoneSlug,
  value,
  onPick,
  excludePoleId,
  recenter = 0,
}: {
  zoneSlug: string;
  value: { lat: number; lng: number } | null;
  onPick: (lat: number, lng: number) => void;
  /** Düzenlenen direk: işaret olarak çizildiği için listeden çıkarılır. */
  excludePoleId?: string;
  /** Artınca harita `value`'ya gider (dışarıdan gelen konum: GPS). */
  recenter?: number;
}) {
  const { poles, devices, faultsByDevice } = useLighting();
  const now = useNow(15_000);
  const [provider, setProvider] = useState<"google" | "osm" | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const focusSeq = useRef(0);
  const [focus, setFocus] = useState<{ key: string; lat: number; lng: number } | null>(() =>
    value ? { key: "init", lat: value.lat, lng: value.lng } : null,
  );

  // Dışarıdan konum geldi: haritayı oraya götür (render sırasında, efekt yok).
  const [seenRecenter, setSeenRecenter] = useState(recenter);
  if (recenter !== seenRecenter) {
    setSeenRecenter(recenter);
    if (value) setFocus({ key: `r${recenter}`, lat: value.lat, lng: value.lng });
  }

  const located = poles.filter((p) => p.id !== excludePoleId && p.lat !== null && p.lng !== null);
  const inZone = located.filter((p) => p.zoneSlug === zoneSlug);
  const shown = inZone.length > 0 ? inZone : located;
  const stateOf = poleStateResolver(devices, faultsByDevice, now);
  const mapPoles: MapPole[] = shown.map((p) => ({
    id: p.id,
    code: p.code,
    lat: p.lat!,
    lng: p.lng!,
    state: stateOf(p),
  }));

  // Öneri önceliği: gösterilen direklerin ağırlık merkezi (yoksa sunucu Kocaeli'yi alır).
  const nearKey = shown.map((p) => p.id).join(",");
  const near = useMemo(() => {
    if (shown.length === 0) return null;
    const lat = shown.reduce((s, p) => s + p.lat!, 0) / shown.length;
    const lng = shown.reduce((s, p) => s + p.lng!, 0) / shown.length;
    return { lat, lng };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearKey]);

  const onProvider = useCallback((p: "google" | "osm") => setProvider(p), []);
  const onAddAt = useCallback(
    (lat: number, lng: number) => {
      setFound(null);
      onPick(lat, lng);
    },
    [onPick],
  );
  const onMove = useCallback(
    (_id: string, lat: number, lng: number) => {
      setFound(null);
      onPick(lat, lng);
    },
    [onPick],
  );

  return (
    <div className="flex flex-col gap-2.5">
      {provider === "google" ? (
        <div>
          <AddressAutocomplete
            scope={{ zoneSlug, near }}
            enabled
            value={query}
            onChange={(text) => {
              setQuery(text);
              setSearchError(null);
            }}
            onPick={(place) => {
              setFound(place.label);
              setSearchError(null);
              setFocus({ key: `s${++focusSeq.current}`, lat: place.lat, lng: place.lng });
            }}
            onEnter={() => {
              if (query.trim().length >= 3) setSearchError("Listeden bir yer seçin ya da haritada tıklayın.");
            }}
            onError={setSearchError}
            enterPicksFirst
            placeholder="Yer ara: park, cadde, mahalle… (örn. Sekapark)"
            ariaLabel="Haritada yer ara"
            className="field"
          />
          {searchError ? <p className="mt-1.5 text-[12.5px] text-danger">{searchError}</p> : null}
        </div>
      ) : null}

      <div className="relative h-[300px] overflow-hidden rounded-xl border border-border bg-panel-2">
        <PoleMap
          poles={mapPoles}
          compact
          addMode
          onAddAt={onAddAt}
          editPole={value ? { id: PIN_ID, lat: value.lat, lng: value.lng } : null}
          onMove={onMove}
          fitKey={`picker:${zoneSlug}`}
          focus={focus}
          onProvider={onProvider}
        />
      </div>

      <p className={`text-[12.5px] leading-normal ${found ? "font-medium text-accent" : "text-muted"}`}>
        {found
          ? `${found} bulundu. Şimdi direğin tam yerine haritada tıklayın.`
          : value
            ? "İşareti sürükleyerek ya da başka bir yere tıklayarak konumu düzeltebilirsiniz."
            : provider === "google"
              ? "Yeri arayın ya da haritayı kaydırıp direğin yerine tıklayın."
              : "Haritayı kaydırıp direğin yerine tıklayın."}
      </p>
    </div>
  );
}
