/**
 * Yeni direğe önerilen numara (saf): bölgede en son kalınan numaranın bir
 * sonrakisi.
 *
 * Numaralar "önek + sayı + sonek" olarak ayrıştırılır (`K-104`, `SP007`,
 * `12`, `D-12A`). Bölgede en çok kullanılan önek/sonek kalıbı seçilir, o
 * kalıptaki en büyük sayıya 1 eklenir; baştaki sıfırlar korunur (`SP007` →
 * `SP008`). Numara müşteri içinde benzersiz olduğu için (harf duyarsız) dolu
 * numaralar atlanır. Bölgede sayı içeren numara yoksa `null` (öneri yok).
 */

const CODE_RE = /^(.*?)(\d+)(\D*)$/;

interface ParsedCode {
  prefix: string;
  num: number;
  width: number;
  suffix: string;
}

function parse(code: string): ParsedCode | null {
  const m = CODE_RE.exec(code.trim());
  if (!m) return null;
  const num = Number(m[2]);
  if (!Number.isSafeInteger(num)) return null;
  return { prefix: m[1], num, width: m[2].length, suffix: m[3] };
}

/**
 * @param zoneCodes  bölgedeki direklerin numaraları
 * @param takenCodes müşterinin bütün direk numaraları (çakışma kontrolü)
 */
export function nextPoleCode(zoneCodes: string[], takenCodes: Iterable<string>): string | null {
  const groups = new Map<string, { prefix: string; suffix: string; count: number; max: ParsedCode }>();
  for (const code of zoneCodes) {
    const p = parse(code);
    if (!p) continue;
    const key = `${p.prefix.toLocaleUpperCase("tr")}\u0000${p.suffix.toLocaleUpperCase("tr")}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { prefix: p.prefix, suffix: p.suffix, count: 1, max: p });
    else {
      g.count++;
      if (p.num > g.max.num || (p.num === g.max.num && p.width > g.max.width)) g.max = p;
    }
  }
  let best: { prefix: string; suffix: string; count: number; max: ParsedCode } | null = null;
  for (const g of groups.values()) {
    // En çok kullanılan kalıp; eşitlikte en büyük sayıya ulaşan.
    if (!best || g.count > best.count || (g.count === best.count && g.max.num > best.max.num)) best = g;
  }
  if (!best) return null;

  const taken = new Set<string>();
  for (const c of takenCodes) taken.add(c.trim().toLocaleLowerCase("tr"));
  const { prefix, suffix, max } = best;
  for (let n = max.num + 1, guard = 0; guard < 10_000; n++, guard++) {
    const code = `${prefix}${String(n).padStart(max.width, "0")}${suffix}`;
    if (code.length > 50) return null;
    if (!taken.has(code.toLocaleLowerCase("tr"))) return code;
  }
  return null;
}
