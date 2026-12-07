"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  DeviceView,
  LampView,
  LiveSummary,
  OpenFault,
  PoleView,
  Zone,
  ZoneGroupView,
  ZoneStatus,
} from "./types";
import type { PoleLocationSource } from "@/types/lighting";
import { runsGroupEffect, type CommandTargets, type LampRef } from "./selection";
import type { Action, LiveEvent } from "@/types/lighting";
import { useLiveStatus } from "./useLiveStatus";
import { useReconcile } from "./useReconcile";
import { useApi } from "./panel";

/**
 * Müşteri panelinin ortak canlı durumu: bölgeler, cihazlar, ölçülmüş özet,
 * süren arızalar ve bunları değiştiren komutlar. `/c/[customer]/layout.tsx`
 * bir kez kurar; sayfalar (Genel Bakış, Bölgeler, Cihazlar…) arasında
 * gezinirken state, SSE aboneliği ve uçuştaki komut korumaları kaybolmaz.
 */

/** Slider sürüklenirken publish selini önler; bırakılınca komut bu kadar sonra gider. */
const DIM_DEBOUNCE_MS = 150;

/** Cihaz raporu gelince ölçüm özetinin tazelenmesi bu kadar geciktirilir. */
const LIVE_REFRESH_MS = 1500;

/** "Tüm Sistem" slider'ının debounce anahtarı (bölge slug'larıyla çakışmaz). */
const ALL_KEY = "__all__";
/** Toplu seçim şiddet kaydırıcısının debounce anahtarı. */
const SEL_KEY = "__selection__";

type ApiFn = (path: string) => string;

type CommandBody = { action: Action; value?: number; number?: number; text?: string; channel?: number };

async function postCommand(api: ApiFn, path: string, body: CommandBody): Promise<number | undefined> {
  const res = await fetch(api(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Komut başarısız (${res.status})`);
  const json = await res.json().catch(() => null);
  return json?.data?.seq;
}

/** Tek bölge → `Meven:<slug>/cmd` (tek publish, Kural #3). */
function sendZone(api: ApiFn, zoneId: string, body: CommandBody) {
  return postCommand(api, `/api/zones/${zoneId}/command`, body);
}

/** Alt grup → `Meven:<grup>/cmd` (tek publish; yalnızca senkron üyelere ulaşır). */
function sendGroup(api: ApiFn, zoneId: string, slug: string, body: CommandBody) {
  return postCommand(api, `/api/zones/${zoneId}/groups/${slug}/command`, body);
}

/** Tek cihaz → `Meven:<MAC>/cmd`. `channel` varsa tek lamba, yoksa tüm lambaları. */
function sendDevice(api: ApiFn, mac: string, body: CommandBody) {
  return postCommand(api, `/api/devices/${mac}/command`, body);
}

/**
 * Müşterinin "Tüm Sistem"i → müşterinin her cihazının MAC topic'ine publish
 * (sunucu tarafında fanout; Meven:all/cmd diğer müşterileri de sürerdi).
 */
function sendAll(api: ApiFn, body: CommandBody) {
  return postCommand(api, `/api/command/all`, body);
}

/** JSON yanıtı okuyup hata metnini `Error`'a çevirir. */
async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.error ?? `${fallback} (${res.status})`);
  return j.data as T;
}

/** Master slider başlangıcı: zone'ların ortalama parlaklığından türetilir. */
function deriveMaster(zones: Zone[]): number {
  if (zones.length === 0) return 50;
  const sum = zones.reduce((a, z) => a + z.brightness, 0);
  return Math.round(sum / zones.length);
}

/**
 * Cihazın lambalarına yama uygular (`channels` verilirse yalnızca onlara).
 * Cihaz-seviyesi `activeFx` lambalardan yeniden türetilir; lamba kaydı yoksa
 * (cihaz henüz raporlamadı) cihazın "Tüm cihaz" snapshot'ı (`masterOn/
 * Brightness`, sunucuda `patchDeviceMaster`) ve kendi `activeFx`'i güncellenir
 * — `deviceState` lambasız cihazda bunları okur.
 */
function patchDevice(d: DeviceView, patch: Partial<LampView>, channels?: Set<number>): DeviceView {
  if (d.lamps.length === 0) {
    if (channels) return d;
    const next = { ...d };
    if (patch.activeFx !== undefined) next.activeFx = patch.activeFx;
    if (typeof patch.isOn === "boolean") next.masterOn = patch.isOn;
    if (typeof patch.brightness === "number") next.masterBrightness = patch.brightness;
    return next;
  }
  const lamps = d.lamps.map((l) => (!channels || channels.has(l.channel) ? { ...l, ...patch } : l));
  return { ...d, lamps, activeFx: lamps.find((l) => l.activeFx != null)?.activeFx ?? null };
}

/** Olaydaki tanımlı alanlar → lamba yaması (undefined alanlara dokunulmaz). */
function lampPatchFrom(e: LiveEvent): Partial<LampView> {
  const p: Partial<LampView> = {};
  if (typeof e.isOn === "boolean") p.isOn = e.isOn;
  if (typeof e.brightness === "number") p.brightness = e.brightness;
  if (e.activeFx !== undefined) p.activeFx = e.activeFx;
  return p;
}

function groupBy<T>(items: T[], key: (item: T) => string | null): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    if (k === null) continue;
    const arr = m.get(k);
    if (arr) arr.push(it);
    else m.set(k, [it]);
  }
  return m;
}

export interface ZoneValues {
  name: string;
  district: string;
  poleCount: number;
  /** Yalnızca admin + düzenleme: bölgeyi başka müşteriye taşı. */
  customerSlug?: string;
}

export interface DeviceValues {
  mac: string;
  zoneSlug: string;
  name?: string;
}

/** Direk formu / harita / içe aktarma → API. `deviceMac: ""` bağı kaldırır. */
export interface PoleValues {
  zoneSlug: string;
  code: string;
  name?: string;
  lat: number | null;
  lng: number | null;
  locationSource?: PoleLocationSource;
  /** GPS doğruluğu (m). */
  locationAccuracyM?: number | null;
  notes?: string;
  deviceMac?: string;
}

/**
 * Efekt hedefi: müşterinin tüm sistemi ya da seçili bölgeler (slug), cihazlar
 * (MAC, tüm lambaları) ve tek lambalar (MAC + kanal). Bölgenin tamamı
 * seçiliyse bölge komutu (tek publish) gider — planı `selection.ts →
 * planTargets` çıkarır.
 */
export type EffectTarget = "all" | CommandTargets;

/** Cihaz komutlarının pending/seq anahtarı — bölge slug'larıyla çakışmaz. */
const deviceKey = (mac: string) => `dev:${mac}`;

interface LightingValue {
  zones: Zone[];
  devices: DeviceView[];
  devicesLoading: boolean;
  /** Cihazlardan ölçülmüş özet; yüklenene kadar null (tahmine düşülür). */
  live: LiveSummary | null;
  /** O an süren lamba arızaları (cihaz + bölge bilgisiyle). */
  faults: OpenFault[];
  faultsByZone: Map<string, OpenFault[]>;
  faultsByDevice: Map<string, OpenFault[]>;
  /** Müşterinin direkleri (konum + bağlı cihaz). */
  poles: PoleView[];
  polesLoading: boolean;
  /** "Tüm Sistem" aç/kapa ve şiddeti — bölgelerden TÜRETİLMEZ (bkz. provider). */
  masterOn: boolean;
  masterBrightness: number;

  toggleZone: (id: string, on: boolean) => void;
  setZoneBrightness: (id: string, value: number) => void;
  setAll: (on: boolean) => void;
  setAllBrightness: (value: number) => void;
  applyEffect: (target: EffectTarget, number: number, text?: string) => void;
  stopEffect: (target: EffectTarget) => void;
  /** Seçili bölge/cihaz/lambaları aç/kapat (toplu kontrol). */
  setTargetsPower: (target: CommandTargets, on: boolean) => void;
  /** Seçili bölge/cihaz/lambaların şiddeti; kaydırıcı için debounce'lu. */
  setTargetsBrightness: (target: CommandTargets, value: number) => void;

  createZone: (values: ZoneValues) => Promise<Zone>;
  updateZone: (id: string, values: ZoneValues) => Promise<void>;
  deleteZone: (id: string) => Promise<void>;
  createDevice: (values: DeviceValues) => Promise<DeviceView>;
  /** `values.mac` farklıysa MAC düzeltilir; döner: cihazın (yeni) MAC'i. */
  updateDevice: (
    mac: string,
    values: { zoneSlug: string; name: string; mac?: string; poleId?: string },
  ) => Promise<string>;
  deleteDevice: (mac: string) => Promise<void>;
  createPole: (values: PoleValues) => Promise<PoleView>;
  /** Kısmi güncelleme (örn. yalnızca konum); döner: güncel direk. */
  updatePole: (id: string, values: Partial<PoleValues>) => Promise<PoleView>;
  deletePole: (id: string) => Promise<void>;
  /** İçe aktarma sonrası: direkleri ve (bağlar değiştiği için) cihazları yeniden oku. */
  reloadPoles: () => void;
  /**
   * Cihaz penceresinde armatür eklenince / düzenlenince / silinince cihaz
   * satırının lamba listesi hemen güncellensin (yoksa 30 sn'lik mutabakatı
   * beklerdi).
   */
  setDeviceLamps: (mac: string, lamps: LampView[]) => void;

  /** Müşterinin alt grupları (bölge bölge). Üyelik `DeviceView.groups`'ta. */
  groups: ZoneGroupView[];
  createGroup: (zoneId: string, name: string) => Promise<ZoneGroupView>;
  renameGroup: (zoneId: string, slug: string, name: string) => Promise<void>;
  deleteGroup: (zoneId: string, slug: string) => Promise<void>;
  /** Toplu üyelik: cihazlara ayrı ayrı zone_add / zone_remove gider (sunucu). */
  setGroupMembers: (
    zoneId: string,
    slug: string,
    change: { add?: string[]; remove?: string[] },
  ) => Promise<void>;
}

const LightingContext = createContext<LightingValue | null>(null);

export function LightingProvider({
  initialZones,
  children,
}: {
  initialZones: Zone[];
  children: React.ReactNode;
}) {
  const api = useApi();
  const [zones, setZones] = useState<Zone[]>(initialZones);
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [live, setLive] = useState<LiveSummary | null>(null);
  const [faults, setFaults] = useState<OpenFault[]>([]);
  const [poles, setPoles] = useState<PoleView[]>([]);
  const [polesLoading, setPolesLoading] = useState(true);
  const [groups, setGroups] = useState<ZoneGroupView[]>([]);
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Master (Tüm Sistem) slider'ı BAĞIMSIZ state'tir — bölge ortalamasından
  // TÜRETİLMEZ. Tek bir bölgenin parlaklığını değiştirmek master'ı oynatmamalı.
  // Cross-client senkron için yalnızca "Tüm Sistem" komutunun SSE'deki
  // scope:"all" olayıyla güncellenir (bkz. onLive).
  const [masterBrightness, setMasterBrightness] = useState(() => deriveMaster(initialZones));
  // Master switch de BAĞIMSIZ — bölgelerden türetilmez ("zones.some(isOn)").
  // Tek bir bölgeyi açıp kapamak master switch'i oynatmamalı; master yalnızca
  // "Tüm Sistem" komutuyla (yerel + scope:"all" echo) değişir.
  const [masterOn, setMasterOn] = useState(() => initialZones.some((z) => z.isOn));
  // scope:"all" olaylarının eski/yeni ayrımı + yerel all-komutu uçuşta guard'ı.
  const masterSeqRef = useRef(0);
  const masterPendingRef = useRef(0);

  const dimTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Son bilinen komut seq'i (zone bazlı) — SSE echo'sundan ve bu client'ın
  // kendi komutunun POST cevabından güncellenir; sırası bozulmuş eski
  // echo'ları eler (bkz. lib/mqtt.ts recordCommand).
  const lastSeqRef = useRef<Map<string, number>>(new Map());

  // Bir zone için yanıtı henüz dönmemiş (in-flight) komut sayısı. Bu > 0 iken
  // gelen HİÇBİR SSE echo'su uygulanmaz: kullanıcı zaten daha yeni bir komut
  // gönderdi ama o komutun kendi seq'i henüz bilinmiyor, dolayısıyla seq
  // karşılaştırması tek başına yetersiz — az önce gönderilmiş ama seq'i henüz
  // dönmemiş bir düzenlemenin üzerine, seq'i "eski değil" görünen ama aslında
  // bayat bir echo'nun yazmasını bununla engelliyoruz.
  const pendingRef = useRef<Map<string, number>>(new Map());

  // Son komutun gönderilme anı — mutabakat (useReconcile) bunun hemen ardından
  // çalışırsa optimistic durumu bayat DB verisiyle ezebilir: `recordCommand`
  // arka planda (`after()`) yazdığı için publish ile DB arasında kısa bir
  // pencere var (bkz. Kural #10).
  const lastCommandAtRef = useRef(0);

  function applySeq(target: string, seq: number | undefined) {
    if (typeof seq !== "number") return;
    const cur = lastSeqRef.current.get(target);
    if (cur === undefined || seq > cur) lastSeqRef.current.set(target, seq);
  }
  function beginPending(target: string) {
    lastCommandAtRef.current = Date.now();
    pendingRef.current.set(target, (pendingRef.current.get(target) ?? 0) + 1);
  }
  function endPending(target: string) {
    const n = (pendingRef.current.get(target) ?? 1) - 1;
    if (n <= 0) pendingRef.current.delete(target);
    else pendingRef.current.set(target, n);
  }

  // Cihaz başına komut sırası. Tüm hattı süren efektin durdurulması (kanalsız
  // dim) ile ardından gelen lamba komutları sunucuya bu sırayla ulaşmalı;
  // paralel POST'lar ters sırada varıp lamba komutunu ezebilirdi
  // (DeviceControlModal `fxStopRef` ile aynı kural).
  const deviceChains = useRef<Map<string, Promise<unknown>>>(new Map());

  // Toplu şiddet kaydırıcısının son hedefi + kaydırma boyunca grup efekti
  // durdurulması gereken cihazlar (optimistic yama efekti hemen sildiği için
  // gönderim anında artık görünmez).
  const selDimRef = useRef<{ target: CommandTargets; value: number; stop: Set<string> } | null>(null);

  const faultsByZone = useMemo(() => groupBy(faults, (f) => f.zoneSlug), [faults]);
  const faultsByDevice = useMemo(() => groupBy(faults, (f) => f.deviceId), [faults]);

  // ── Okuma ──────────────────────────────────────────────────
  /** Cihazlardan ölçülmüş özet (güç, gerilim, arızalı lamba; cihaz kırılımı). */
  const loadLive = useCallback(() => {
    fetch(api("/api/summary"))
      .then((r) => r.json())
      .then((j) => {
        if (j.data) setLive(j.data as LiveSummary);
      })
      .catch(() => {});
  }, [api]);

  /** O an süren arızalar (bölge detayı + cihaz rozeti + arızalar sayfası). */
  const loadFaults = useCallback(() => {
    fetch(api("/api/faults"))
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.data)) setFaults(j.data as OpenFault[]);
      })
      .catch(() => {});
  }, [api]);

  const loadDevices = useCallback(() => {
    fetch(api("/api/devices"))
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.data)) setDevices(j.data as DeviceView[]);
      })
      .catch(() => {})
      .finally(() => setDevicesLoading(false));
  }, [api]);

  const loadPoles = useCallback(() => {
    fetch(api("/api/poles"))
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.data)) setPoles(j.data as PoleView[]);
      })
      .catch(() => {})
      .finally(() => setPolesLoading(false));
  }, [api]);

  const loadGroups = useCallback(() => {
    fetch(api("/api/groups"))
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.data)) setGroups(j.data as ZoneGroupView[]);
      })
      .catch(() => {});
  }, [api]);

  useEffect(() => {
    loadLive();
    loadFaults();
    loadDevices();
    loadPoles();
    loadGroups();
  }, [loadLive, loadFaults, loadDevices, loadPoles, loadGroups]);

  /**
   * SSE kaçarsa ekran bayat kalmasın.
   *
   * Ölçüm özeti, arızalar ve cihaz listesi HER ZAMAN tazelenir (cihazdan gelen
   * gerçek veri, optimistic durumla çakışmaz). Bölgeler ise uçuşta komut
   * varken ya da az önce komut gönderildiyse atlanır — yoksa henüz DB'ye
   * yazılmamış optimistic durumun üstüne eski değer biner.
   */
  const reconcile = useCallback(() => {
    loadLive();
    loadFaults();
    // Direkler ve alt gruplar komutla değişmez (kayıt verisi); başka
    // kullanıcının düzenlemesi gelsin.
    loadPoles();
    loadGroups();
    // Cihaz listesi lamba snapshot'ı (komutla optimistic değişen açık/şiddet/
    // efekt) taşır; bölgelerle aynı koruma: uçuşta ya da az önce komut varsa atla.
    if (pendingRef.current.size > 0) return;
    if (Date.now() - lastCommandAtRef.current < 5_000) return;
    loadDevices();
    fetch(api("/api/zones"))
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.data)) setZones(j.data as Zone[]);
      })
      .catch(() => {});
  }, [api, loadLive, loadFaults, loadDevices, loadPoles, loadGroups]);
  useReconcile(reconcile);

  /**
   * Cihaz raporu gelince özeti tazele. Her lamba ayrı mesaj yayınladığından
   * art arda gelen raporlar tek fetch'te birleşsin diye kısa bir pencere beklenir.
   */
  const scheduleLiveRefresh = useCallback(() => {
    if (liveTimer.current) return;
    liveTimer.current = setTimeout(() => {
      liveTimer.current = null;
      loadLive();
      loadFaults();
    }, LIVE_REFRESH_MS);
  }, [loadLive, loadFaults]);

  useEffect(() => {
    const timer = liveTimer;
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  // ── Canlı durum (SSE) ──────────────────────────────────────
  const onLive = useCallback(
    (e: LiveEvent) => {
      // Ölçüm özeti (güç/gerilim/arıza) cihaz raporundan sonra DB'den okunur;
      // olayın kendisi bu değerleri taşımaz. Bölge filtresinden ÖNCE ele alınır.
      if (e.kind === "telemetry" || e.kind === "ack") scheduleLiveRefresh();

      // Lamba (kanal) olayı: komut yankısı (cihaz/bölge/"Tüm Sistem" komutları
      // sunucuda lamba başına yayınlanır) ya da kanal telemetrisi → o lambanın
      // snapshot'ı. Cihaza ya da bölgesine uçuşta komut varken uygulanmaz;
      // komut yankılarında lamba başına seq ile eski olay elenir. Telemetri,
      // komutun hemen ardından cihazın henüz uygulamadığı eski durumu
      // taşıyabileceği için son komuttan sonraki 3 sn'de atlanır.
      if (
        e.deviceId &&
        typeof e.channel === "number" &&
        (e.kind === "command" || e.kind === "telemetry")
      ) {
        const key = deviceKey(e.deviceId);
        if ((pendingRef.current.get(key) ?? 0) > 0) return;
        if (e.kind === "telemetry" && Date.now() - lastCommandAtRef.current < 3_000) return;
        if (e.kind === "command" && typeof e.seq === "number") {
          const lampKey = `${key}:${e.channel}`;
          const lastSeq = lastSeqRef.current.get(lampKey);
          if (lastSeq !== undefined && e.seq < lastSeq) return;
          lastSeqRef.current.set(lampKey, e.seq);
        }
        const ch = e.channel;
        const patch = lampPatchFrom(e);
        if (e.kind === "telemetry") patch.status = e.status === "error" ? "fault" : "ok";
        setDevices((ds) =>
          ds.map((d) => {
            if (d.deviceId !== e.deviceId) return d;
            if (d.zoneSlug && (pendingRef.current.get(d.zoneSlug) ?? 0) > 0) return d;
            if (d.lamps.some((l) => l.channel === ch)) return patchDevice(d, patch, new Set([ch]));
            // Yeni lamba (tarama sonrası ilk rapor): listeye eklenir.
            const lamp: LampView = {
              channel: ch,
              name: null,
              isOn: false,
              brightness: 0,
              activeFx: null,
              status: "ok",
              ...patch,
            };
            const lamps = [...d.lamps, lamp].sort((a, b) => a.channel - b.channel);
            return { ...d, lamps, lampCount: lamps.length };
          }),
        );
        return;
      }

      // Cihaz satırı: `ack` → hata rozeti (başarılı yanıtta temizlenir) + son
      // görülme; cihaz-seviyesi `telemetry` → son görülme ve cihaz agregatı.
      // Kanal bazlı telemetri atlanır (agregatı backend ayrıca gönderir).
      // Cihaz-seviyesi komut yankısı (kanalsız) → çalışan efekt (Efektler sayfası).
      if (e.deviceId && e.kind === "command" && typeof e.channel !== "number") {
        const key = deviceKey(e.deviceId);
        if ((pendingRef.current.get(key) ?? 0) > 0) return; // daha yeni komut uçuşta
        if (typeof e.seq === "number") {
          const lastSeq = lastSeqRef.current.get(key);
          if (lastSeq !== undefined && e.seq < lastSeq) return; // eski komut-echo
          lastSeqRef.current.set(key, e.seq);
        }
        // "Tüm cihaz" snapshot'ı (devices.master_*) + çalışan efekt.
        setDevices((ds) =>
          ds.map((d) => {
            if (d.deviceId !== e.deviceId) return d;
            const next = { ...d };
            if (typeof e.activeFx !== "undefined") next.activeFx = e.activeFx;
            if (typeof e.isOn === "boolean") next.masterOn = e.isOn;
            if (typeof e.brightness === "number") next.masterBrightness = e.brightness;
            return next;
          }),
        );
        return;
      }

      // Bölge aboneliği durumu (lib/zoneSync): alt grup / bölge bilgisi cihaza
      // uygulandı mı. Grup komutunun tek publish olup olamayacağı buna bağlı.
      if (e.deviceId && e.kind === "zone_sync") {
        const zs = e.zoneSync ?? null;
        setDevices((ds) => ds.map((d) => (d.deviceId === e.deviceId ? { ...d, zoneSync: zs } : d)));
        return;
      }

      // DALI taraması sonucu: içeriği Bakım sekmesi kendisi dinler
      // (DeviceMaintenance); burada yalnızca cihazın son görülmesi tazelenir.
      if (e.deviceId && e.kind === "commission") {
        setDevices((ds) => ds.map((d) => (d.deviceId === e.deviceId ? { ...d, lastSeen: e.at } : d)));
        return;
      }

      // Sağlık mesajı (~30 sn): firmware sürümü + OTA durumu + son görülme.
      if (e.deviceId && e.kind === "health") {
        setDevices((ds) =>
          ds.map((d) =>
            d.deviceId === e.deviceId
              ? {
                  ...d,
                  lastSeen: e.at,
                  healthAt: e.at,
                  firmwareVersion: e.firmwareVersion ?? d.firmwareVersion,
                  ota: e.ota ?? null,
                }
              : d,
          ),
        );
        return;
      }

      if (
        e.deviceId &&
        (e.kind === "ack" || (e.kind === "telemetry" && typeof e.channel !== "number"))
      ) {
        setDevices((ds) =>
          ds.map((d) => {
            if (d.deviceId !== e.deviceId) return d;
            const next = { ...d, lastSeen: e.at };
            if (e.kind === "ack") {
              next.lastError = e.error ?? null;
              next.lastErrorAt = e.error ? e.at : null;
              return next;
            }
            if (typeof e.isOn === "boolean") next.relayStatus = e.isOn ? "on" : "off";
            if (typeof e.brightness === "number") next.brightness = e.brightness;
            return next;
          }),
        );
      }

      // "Tüm Sistem" kapsam olayı: yalnızca master'ı senkronlar (bölge
      // durumları kendi zoneSlug'lı olaylarıyla ayrıca güncellenir). Tek bölge
      // değişimi bu olayı üretmez, dolayısıyla master oynamaz.
      if (e.scope === "all") {
        if (masterPendingRef.current > 0) return; // yerel all-komutu uçuşta
        if (typeof e.seq === "number") {
          if (e.seq < masterSeqRef.current) return; // eski echo
          masterSeqRef.current = e.seq;
        }
        if (typeof e.isOn === "boolean") setMasterOn(e.isOn);
        if (typeof e.brightness === "number") setMasterBrightness(e.brightness);
        return; // scope:"all" olayının zoneSlug'ı yok
      }

      if (!e.zoneSlug) return;
      if ((pendingRef.current.get(e.zoneSlug) ?? 0) > 0) return; // daha yeni komut uçuşta
      if (typeof e.seq === "number") {
        const lastSeq = lastSeqRef.current.get(e.zoneSlug);
        if (lastSeq !== undefined && e.seq < lastSeq) return; // eski komut-echo
        lastSeqRef.current.set(e.zoneSlug, e.seq);
      }
      setZones((prev) =>
        prev.map((z) => {
          if (z.id !== e.zoneSlug) return z;
          const next: Zone = { ...z };
          // Parlaklık/açık-kapalı/efekt YALNIZCA komut olaylarından güncellenir
          // (üstten alta). Cihaz telemetrisi bölge değerlerini ALTTAN ÜSTE
          // değiştirmez — yalnızca arıza (status) bubble eder.
          if (e.kind === "command") {
            if (typeof e.isOn === "boolean") next.isOn = e.isOn;
            if (typeof e.brightness === "number") next.brightness = e.brightness;
            if (typeof e.activeFx !== "undefined") next.activeFx = e.activeFx;
          }
          if (e.deviceId) next.status = (e.status === "error" ? "fault" : "ok") as ZoneStatus;
          return next;
        }),
      );
      // Bölge (ve "Tüm Sistem"in bölge başına) komutu bölgedeki cihazların
      // "Tüm cihaz" snapshot'ını da yazar (sunucu: patchDeviceMaster).
      if (e.kind === "command" && !e.deviceId) {
        const slug = e.zoneSlug;
        setDevices((ds) =>
          ds.map((d) => {
            if (d.zoneSlug !== slug) return d;
            const next = { ...d };
            if (typeof e.isOn === "boolean") next.masterOn = e.isOn;
            if (typeof e.brightness === "number") next.masterBrightness = e.brightness;
            return next;
          }),
        );
      }
    },
    [scheduleLiveRefresh],
  );
  useLiveStatus(onLive);

  // ── Komutlar (optimistic + API) ────────────────────────────
  /** Tek bölgeye komut; seq/pending korumasıyla. Hata olursa `rollback`. */
  function commandZone(id: string, body: CommandBody, rollback?: () => void) {
    beginPending(id);
    sendZone(api, id, body)
      .then((seq) => applySeq(id, seq))
      .catch(() => rollback?.())
      .finally(() => endPending(id));
  }

  /**
   * Tek cihaza komut (`channel` yoksa tüm lambaları); seq/pending korumasıyla.
   * Cihazın sırasına girer: önceki komutu (ör. grup efekti durdurması) bitmeden
   * gönderilmez.
   */
  function commandDevice(mac: string, body: CommandBody, rollback?: () => void) {
    const key = deviceKey(mac);
    beginPending(key);
    const prior = deviceChains.current.get(mac) ?? Promise.resolve();
    const p = prior
      .then(() => sendDevice(api, mac, body))
      .then((seq) => applySeq(key, seq))
      .catch(() => rollback?.())
      .finally(() => endPending(key));
    deviceChains.current.set(mac, p);
  }

  /**
   * Alt gruba komut (tek publish). Üyelerin cihaz anahtarları pending tutulur:
   * grup komutunun yankısı cihaz/lamba olayları olarak gelir.
   */
  function commandGroup(slug: string, body: CommandBody) {
    const members = devices.filter((d) => d.groups.includes(slug));
    const zoneId = members[0]?.zoneSlug;
    if (!zoneId) return;
    const keys = members.map((d) => deviceKey(d.deviceId));
    keys.forEach(beginPending);
    sendGroup(api, zoneId, slug, body)
      .then((seq) => keys.forEach((k) => applySeq(k, seq)))
      .catch(() => {})
      .finally(() => keys.forEach(endPending));
  }

  /**
   * Efekt durdurmada lambaların döneceği şiddet: bölgenin son şiddeti. Bölgeye
   * hiç şiddet verilmemişse (0) %100 — yoksa tek lambayı hedefleyen işlem,
   * efekti cihazın tamamında durdururken diğer lambaları da söndürürdü.
   */
  function zoneBrightnessOf(d: DeviceView | undefined): number {
    const b = zones.find((z) => z.id === d?.zoneSlug)?.brightness ?? 0;
    return b > 0 ? b : 100;
  }

  /**
   * Lamba komutları. Lamba tüm hattı süren (çok lambalı) bir efektteyse efekt
   * önce cihazın TAMAMINDA durdurulur (kanalsız dim) — yoksa yalnızca o lamba
   * durur, diğerleri efekte devam ederdi. Lamba komutları cihaz sırasıyla bu
   * durdurmanın ardından gider. `forceStop`: gönderim anında efekti artık
   * görünmeyen (optimistic silinmiş) ama durdurulması gereken cihazlar.
   */
  function commandLamps(
    refs: LampRef[],
    makeBody: (lamp: LampView | undefined) => CommandBody,
    patch: Partial<LampView>,
    forceStop?: Set<string>,
  ) {
    for (const [mac, list] of groupBy(refs, (r) => r.mac)) {
      const d = devices.find((x) => x.deviceId === mac);
      const channels = new Set(list.map((r) => r.channel));
      if (forceStop?.has(mac) || (d && runsGroupEffect(d))) {
        const value = zoneBrightnessOf(d);
        setDevices((ds) =>
          ds.map((x) =>
            x.deviceId === mac ? patchDevice(x, { isOn: true, brightness: value, activeFx: null }) : x,
          ),
        );
        commandDevice(mac, { action: "dim", value });
      }
      setDevices((ds) => ds.map((x) => (x.deviceId === mac ? patchDevice(x, patch, channels) : x)));
      for (const ch of channels) {
        commandDevice(mac, { ...makeBody(d?.lamps.find((l) => l.channel === ch)), channel: ch });
      }
    }
  }

  /**
   * Toplu hedeflere aynı komut: bölge → bölge komutu (+ bölgedeki cihazların
   * lambaları optimistic), cihaz → kanalsız cihaz komutu, lamba → kanallı.
   */
  function sendTargets(
    t: CommandTargets,
    body: CommandBody,
    lampPatch: Partial<LampView>,
    zonePatch: Partial<Zone>,
    forceStop?: Set<string>,
  ) {
    const zoneSet = new Set(t.zones ?? []);
    const groupSet = new Set(t.groups ?? []);
    const devSet = new Set(t.devices ?? []);
    if (zoneSet.size > 0) {
      setZones((zs) => zs.map((z) => (zoneSet.has(z.id) ? { ...z, ...zonePatch } : z)));
    }
    if (zoneSet.size + groupSet.size + devSet.size > 0) {
      setDevices((ds) =>
        ds.map((d) =>
          devSet.has(d.deviceId) ||
          (d.zoneSlug !== null && zoneSet.has(d.zoneSlug)) ||
          d.groups.some((slug) => groupSet.has(slug))
            ? patchDevice(d, lampPatch)
            : d,
        ),
      );
    }
    for (const id of zoneSet) commandZone(id, body);
    for (const slug of groupSet) commandGroup(slug, body);
    for (const mac of devSet) commandDevice(mac, body);
    if (t.lamps?.length) commandLamps(t.lamps, () => body, lampPatch, forceStop);
  }

  function setTargetsPower(t: CommandTargets, on: boolean) {
    sendTargets(
      t,
      { action: on ? "on" : "off" },
      { isOn: on, activeFx: null },
      { isOn: on, activeFx: null },
    );
  }

  /**
   * Toplu şiddet: ekran anında güncellenir, komut kaydırıcı durunca bir kez
   * gider (DIM_DEBOUNCE_MS). Kaydırma sırasında grup efekti çalışan cihazlar
   * biriktirilir; gönderimde önce onlarda efekt durdurulur.
   */
  function setTargetsBrightness(t: CommandTargets, value: number) {
    const lampPatch: Partial<LampView> = { brightness: value, isOn: true, activeFx: null };
    const zonePatch: Partial<Zone> = { brightness: value, isOn: true, activeFx: null };
    const stop = selDimRef.current?.stop ?? new Set<string>();
    for (const r of t.lamps ?? []) {
      const d = devices.find((x) => x.deviceId === r.mac);
      if (d && runsGroupEffect(d)) stop.add(r.mac);
    }
    selDimRef.current = { target: t, value, stop };

    const zoneSet = new Set(t.zones ?? []);
    const groupSet = new Set(t.groups ?? []);
    const devSet = new Set(t.devices ?? []);
    const lampsByMac = groupBy(t.lamps ?? [], (r) => r.mac);
    setZones((zs) => zs.map((z) => (zoneSet.has(z.id) ? { ...z, ...zonePatch } : z)));
    setDevices((ds) =>
      ds.map((d) => {
        if (
          devSet.has(d.deviceId) ||
          (d.zoneSlug !== null && zoneSet.has(d.zoneSlug)) ||
          d.groups.some((slug) => groupSet.has(slug))
        ) {
          return patchDevice(d, lampPatch);
        }
        const refs = lampsByMac.get(d.deviceId);
        return refs ? patchDevice(d, lampPatch, new Set(refs.map((r) => r.channel))) : d;
      }),
    );

    const timers = dimTimers.current;
    clearTimeout(timers.get(SEL_KEY));
    timers.set(
      SEL_KEY,
      setTimeout(() => {
        timers.delete(SEL_KEY);
        const cur = selDimRef.current;
        selDimRef.current = null;
        if (!cur) return;
        sendTargets(cur.target, { action: "dim", value: cur.value }, lampPatch, zonePatch, cur.stop);
      }, DIM_DEBOUNCE_MS),
    );
  }

  /** "Tüm Sistem" komutu; tüm bölgeler + master için pending tutulur. */
  function commandAll(body: CommandBody, rollback?: () => void) {
    const ids = zones.map((z) => z.id);
    ids.forEach(beginPending);
    masterPendingRef.current += 1;
    sendAll(api, body)
      .then((seq) => {
        ids.forEach((id) => applySeq(id, seq));
        if (typeof seq === "number" && seq > masterSeqRef.current) masterSeqRef.current = seq;
      })
      .catch(() => rollback?.())
      .finally(() => {
        ids.forEach(endPending);
        masterPendingRef.current -= 1;
      });
  }

  // on/off/dim efekti durdurur → activeFx optimistic olarak null'lanır.
  function toggleZone(id: string, on: boolean) {
    const prev = zones;
    setZones((zs) => zs.map((z) => (z.id === id ? { ...z, isOn: on, activeFx: null } : z)));
    setDevices((ds) => ds.map((d) => (d.zoneSlug === id ? patchDevice(d, { isOn: on, activeFx: null }) : d)));
    commandZone(id, { action: on ? "on" : "off" }, () => setZones(prev));
  }

  function setZoneBrightness(id: string, value: number) {
    // dim = aynı zamanda "aç": kapalı bölgede bar sürüklenince optimistic açılır
    // (backend patchFor("dim") de isOn=true yazar). Yoksa bar 0'da kilitli kalır.
    setZones((zs) =>
      zs.map((z) => (z.id === id ? { ...z, brightness: value, isOn: true, activeFx: null } : z)),
    );
    setDevices((ds) =>
      ds.map((d) =>
        d.zoneSlug === id ? patchDevice(d, { brightness: value, isOn: true, activeFx: null }) : d,
      ),
    );
    const timers = dimTimers.current;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        commandZone(id, { action: "dim", value });
      }, DIM_DEBOUNCE_MS),
    );
  }

  function setAll(on: boolean) {
    setMasterOn(on);
    setZones((zs) => zs.map((z) => ({ ...z, isOn: on, activeFx: null })));
    setDevices((ds) => ds.map((d) => patchDevice(d, { isOn: on, activeFx: null })));
    commandAll({ action: on ? "on" : "off" });
  }

  function setAllBrightness(value: number) {
    setMasterBrightness(value); // optimistic — echo (scope:"all") guard ile korunur
    setMasterOn(true); // dim = aç
    setZones((zs) => zs.map((z) => ({ ...z, brightness: value, isOn: true, activeFx: null })));
    setDevices((ds) => ds.map((d) => patchDevice(d, { brightness: value, isOn: true, activeFx: null })));
    const timers = dimTimers.current;
    clearTimeout(timers.get(ALL_KEY));
    timers.set(
      ALL_KEY,
      setTimeout(() => {
        timers.delete(ALL_KEY);
        commandAll({ action: "dim", value });
      }, DIM_DEBOUNCE_MS),
    );
  }

  /**
   * Efekt başlat. Tüm sistem → tek "Tüm Sistem" isteği (sunucu fanout'u);
   * aksi halde her seçili bölgeye bölge komutu, her seçili cihaza cihaz komutu.
   * Bölge komutu o bölgenin cihazlarını da sürdüğü için cihaz satırları da
   * optimistic güncellenir (sunucu yalnızca lamba olaylarını yayınlar).
   */
  function applyEffect(target: EffectTarget, number: number, text?: string) {
    const body: CommandBody = { action: "efekt", number, text };
    const lampPatch: Partial<LampView> = { isOn: true, activeFx: number };
    if (target === "all") {
      setMasterOn(true);
      setZones((zs) => zs.map((z) => ({ ...z, isOn: true, activeFx: number })));
      setDevices((ds) => ds.map((d) => patchDevice(d, lampPatch)));
      commandAll(body);
      return;
    }
    // Lamba hedefleri yalnızca tek lamba efektleri içindir: çok lambalı efektte
    // planTargets lamba seçimini cihazın tamamına yükseltir.
    sendTargets(target, body, lampPatch, { isOn: true, activeFx: number });
  }

  /**
   * Efekti durdur: on/off/dim efekti keser → son şiddete dim gönderilir. Tek
   * cihazın "son şiddeti" bölgesinin şiddetidir (cihaz paneliyle aynı kaynak).
   */
  function stopEffect(target: EffectTarget) {
    if (target === "all") {
      setMasterOn(true);
      setZones((zs) => zs.map((z) => ({ ...z, activeFx: null })));
      setDevices((ds) => ds.map((d) => ({ ...d, activeFx: null })));
      commandAll({ action: "dim", value: masterBrightness });
      return;
    }
    const zoneSet = new Set(target.zones ?? []);
    // Tüm hattı süren efektteki lamba, cihazın tamamında durdurulur.
    const devSet = new Set(target.devices ?? []);
    const lampRefs: LampRef[] = [];
    for (const r of target.lamps ?? []) {
      const d = devices.find((x) => x.deviceId === r.mac);
      if (d && runsGroupEffect(d)) devSet.add(r.mac);
      else lampRefs.push(r);
    }

    setZones((zs) => zs.map((z) => (zoneSet.has(z.id) ? { ...z, activeFx: null } : z)));
    for (const z of zones) {
      if (!zoneSet.has(z.id)) continue;
      setDevices((ds) =>
        ds.map((d) =>
          d.zoneSlug === z.id
            ? patchDevice(d, { isOn: true, brightness: z.brightness, activeFx: null })
            : d,
        ),
      );
      commandZone(z.id, { action: "dim", value: z.brightness });
    }
    for (const d of devices) {
      if (!devSet.has(d.deviceId)) continue;
      // Cihazın kendi son "Tüm cihaz" şiddeti (devices.master_brightness —
      // cihaz panelindeki "Efekti durdur" ile aynı); yoksa ya da 0 ise (efekt
      // durunca karanlık kalmasın) bölgeninki.
      const value = d.masterBrightness ? d.masterBrightness : zoneBrightnessOf(d);
      setDevices((ds) =>
        ds.map((x) =>
          x.deviceId === d.deviceId
            ? patchDevice(x, { isOn: true, brightness: value, activeFx: null })
            : x,
        ),
      );
      commandDevice(d.deviceId, { action: "dim", value });
    }
    // Tek lamba: kendi son şiddetine döner (cihaz panelindeki "Efekti durdur" ile aynı).
    if (lampRefs.length > 0) {
      commandLamps(lampRefs, (lamp) => ({ action: "dim", value: lamp?.brightness ?? 0 }), {
        activeFx: null,
      });
    }
  }

  // ── Bölge CRUD ─────────────────────────────────────────────
  async function createZone(values: ZoneValues): Promise<Zone> {
    const res = await fetch(api(`/api/zones`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const zone = await readJson<Zone>(res, "Oluşturma başarısız");
    setZones((zs) => [...zs, zone].sort((a, b) => a.name.localeCompare(b.name, "tr")));
    return zone;
  }

  async function updateZone(id: string, values: ZoneValues) {
    const res = await fetch(api(`/api/zones/${id}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const data = await readJson<Zone & { movedTo: { slug: string; name: string } | null }>(
      res,
      "Güncelleme başarısız",
    );
    // Başka müşteriye taşınan bölge (cihazlarıyla) bu panelden çıkar.
    if (data.movedTo) {
      setZones((zs) => zs.filter((z) => z.id !== data.id));
      setDevices((ds) => ds.filter((d) => d.zoneSlug !== data.id));
      setPoles((ps) => ps.filter((p) => p.zoneSlug !== data.id));
      return;
    }
    setZones((zs) => zs.map((z) => (z.id === data.id ? data : z)));
    setDevices((ds) => ds.map((d) => (d.zoneSlug === data.id ? { ...d, zoneName: data.name } : d)));
    setPoles((ps) => ps.map((p) => (p.zoneSlug === data.id ? { ...p, zoneName: data.name } : p)));
  }

  async function deleteZone(id: string) {
    const res = await fetch(api(`/api/zones/${id}`), { method: "DELETE" });
    if (!res.ok) throw new Error("Bölge silinemedi");
    setZones((zs) => zs.filter((z) => z.id !== id));
    setDevices((ds) => ds.filter((d) => d.zoneSlug !== id));
    setFaults((fs) => fs.filter((f) => f.zoneSlug !== id));
    setPoles((ps) => ps.filter((p) => p.zoneSlug !== id));
  }

  // ── Cihaz CRUD ─────────────────────────────────────────────
  async function createDevice(values: DeviceValues): Promise<DeviceView> {
    const res = await fetch(api("/api/devices"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, name: values.name?.trim() || undefined }),
    });
    const device = await readJson<DeviceView>(res, "Hata");
    setDevices((ds) => [...ds, device].sort((a, b) => a.deviceId.localeCompare(b.deviceId)));
    return device;
  }

  async function updateDevice(
    mac: string,
    values: { zoneSlug: string; name: string; mac?: string; poleId?: string },
  ) {
    const res = await fetch(api(`/api/devices/${mac}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        zoneSlug: values.zoneSlug,
        name: values.name.trim(),
        ...(values.mac !== undefined ? { mac: values.mac } : {}),
        ...(values.poleId !== undefined ? { poleId: values.poleId } : {}),
      }),
    });
    const patch = await readJson<DeviceView>(res, "Hata");
    // Direk tarafındaki bağ: eski direk boşalır, yeni direk bu cihazı gösterir.
    setPoles((ps) =>
      ps.map((p) =>
        p.id === patch.poleId
          ? { ...p, deviceId: patch.deviceId }
          : p.deviceId === mac
            ? { ...p, deviceId: null }
            : p,
      ),
    );
    // MAC düzeltildi: lambalar, ölçümler ve arızalar yeni MAC'e taşındı (ve
    // yeni MAC'in önceden gelen verisiyle birleşti) — listeyi sunucudan oku.
    if (patch.deviceId !== mac) {
      setDevices((ds) => ds.filter((d) => d.deviceId !== mac).concat(patch));
      loadDevices();
      loadFaults();
      loadLive();
      return patch.deviceId;
    }
    // Yanıt yalnızca kayıt alanlarını taşır; telemetri alanlarını korumak için
    // mevcut satırın üzerine yalnızca değişenleri yaz.
    setDevices((ds) =>
      ds.map((d) =>
        d.deviceId === mac
          ? {
              ...d,
              name: patch.name,
              zoneSlug: patch.zoneSlug,
              zoneName: patch.zoneName,
              poleId: patch.poleId,
              poleCode: patch.poleCode,
              groups: patch.groups,
              zoneSync: patch.zoneSync,
            }
          : d,
      ),
    );
    return mac;
  }

  async function deleteDevice(mac: string) {
    const res = await fetch(api(`/api/devices/${mac}`), { method: "DELETE" });
    if (!res.ok) throw new Error("Cihaz silinemedi");
    setDevices((ds) => ds.filter((d) => d.deviceId !== mac));
    setFaults((fs) => fs.filter((f) => f.deviceId !== mac));
    setPoles((ps) => ps.map((p) => (p.deviceId === mac ? { ...p, deviceId: null } : p)));
  }

  // ── Direk CRUD ─────────────────────────────────────────────
  /** Direğin cihaz bağını cihaz listesine yansıtır (bir direkte tek cihaz). */
  function syncDevicePole(pole: PoleView) {
    setDevices((ds) =>
      ds.map((d) =>
        d.deviceId === pole.deviceId
          ? { ...d, poleId: pole.id, poleCode: pole.code }
          : d.poleId === pole.id
            ? { ...d, poleId: null, poleCode: null }
            : d,
      ),
    );
  }

  async function createPole(values: PoleValues): Promise<PoleView> {
    const res = await fetch(api("/api/poles"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const pole = await readJson<PoleView>(res, "Direk oluşturulamadı");
    setPoles((ps) => [...ps, pole]);
    syncDevicePole(pole);
    return pole;
  }

  async function updatePole(id: string, values: Partial<PoleValues>): Promise<PoleView> {
    const res = await fetch(api(`/api/poles/${id}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const pole = await readJson<PoleView>(res, "Direk güncellenemedi");
    setPoles((ps) => ps.map((p) => (p.id === id ? pole : p)));
    syncDevicePole(pole);
    return pole;
  }

  async function deletePole(id: string) {
    const res = await fetch(api(`/api/poles/${id}`), { method: "DELETE" });
    if (!res.ok) throw new Error("Direk silinemedi");
    setPoles((ps) => ps.filter((p) => p.id !== id));
    setDevices((ds) => ds.map((d) => (d.poleId === id ? { ...d, poleId: null, poleCode: null } : d)));
  }

  function setDeviceLamps(mac: string, lamps: LampView[]) {
    const sorted = [...lamps].sort((a, b) => a.channel - b.channel);
    setDevices((ds) =>
      ds.map((d) =>
        d.deviceId === mac
          ? {
              ...d,
              lamps: sorted,
              lampCount: sorted.length,
              activeFx: sorted.find((l) => l.activeFx != null)?.activeFx ?? null,
            }
          : d,
      ),
    );
  }

  function reloadPoles() {
    loadPoles();
    loadDevices();
  }

  // ── Alt grup CRUD ──────────────────────────────────────────
  async function createGroup(zoneId: string, name: string): Promise<ZoneGroupView> {
    const res = await fetch(api(`/api/zones/${zoneId}/groups`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const group = await readJson<ZoneGroupView>(res, "Alt grup oluşturulamadı");
    setGroups((gs) => [...gs, group].sort((a, b) => a.name.localeCompare(b.name, "tr")));
    return group;
  }

  async function renameGroup(zoneId: string, slug: string, name: string) {
    const res = await fetch(api(`/api/zones/${zoneId}/groups/${slug}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const group = await readJson<ZoneGroupView>(res, "Alt grup güncellenemedi");
    setGroups((gs) => gs.map((x) => (x.slug === slug ? group : x)));
  }

  async function deleteGroup(zoneId: string, slug: string) {
    const res = await fetch(api(`/api/zones/${zoneId}/groups/${slug}`), { method: "DELETE" });
    await readJson<unknown>(res, "Alt grup silinemedi");
    setGroups((gs) => gs.filter((x) => x.slug !== slug));
    setDevices((ds) =>
      ds.map((d) => (d.groups.includes(slug) ? { ...d, groups: d.groups.filter((x) => x !== slug) } : d)),
    );
  }

  async function setGroupMembers(
    zoneId: string,
    slug: string,
    change: { add?: string[]; remove?: string[] },
  ) {
    const res = await fetch(api(`/api/zones/${zoneId}/groups/${slug}/members`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    });
    const group = await readJson<ZoneGroupView>(res, "Üyelik güncellenemedi");
    setGroups((gs) => gs.map((x) => (x.slug === slug ? group : x)));
    const members = new Set(group.members);
    setDevices((ds) =>
      ds.map((d) => {
        if (d.zoneSlug !== zoneId) return d;
        const has = d.groups.includes(slug);
        if (members.has(d.deviceId) === has) return d;
        return {
          ...d,
          groups: has ? d.groups.filter((x) => x !== slug) : [...d.groups, slug],
          // Kesin durum SSE'yle (kind:"zone_sync") gelir; o ana kadar gönderiliyor.
          zoneSync: d.zoneSync && d.zoneSync.status !== "unknown" ? { ...d.zoneSync, status: "pending" } : d.zoneSync,
        };
      }),
    );
  }

  const value: LightingValue = {
    zones,
    devices,
    devicesLoading,
    live,
    faults,
    faultsByZone,
    faultsByDevice,
    poles,
    polesLoading,
    masterOn,
    masterBrightness,
    toggleZone,
    setZoneBrightness,
    setAll,
    setAllBrightness,
    applyEffect,
    stopEffect,
    setTargetsPower,
    setTargetsBrightness,
    createZone,
    updateZone,
    deleteZone,
    createDevice,
    updateDevice,
    deleteDevice,
    createPole,
    updatePole,
    deletePole,
    reloadPoles,
    setDeviceLamps,
    groups,
    createGroup,
    renameGroup,
    deleteGroup,
    setGroupMembers,
  };

  return <LightingContext.Provider value={value}>{children}</LightingContext.Provider>;
}

export function useLighting(): LightingValue {
  const ctx = useContext(LightingContext);
  if (!ctx) throw new Error("useLighting yalnızca müşteri paneli içinde kullanılabilir");
  return ctx;
}
