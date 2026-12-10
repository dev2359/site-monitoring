/**
 * build-ai-evidence.js
 * - input:  results/desktop/*.json, results/mobile/*.json (개별 Lighthouse 리포트)
 * - output: URL 별 "측정 근거" (generate-ai-suggestions.js 가 프롬프트에 넣는다)
 *
 * 왜 필요한가:
 *   ai-input.json 에는 URL 별 점수와 지표 4개(LCP/CLS/TBT/SI)만 있다. 페이지에 대한 정보가
 *   없으니 AI 는 "hero 배너 1.8MB PNG 추정" 같은 그럴듯한 일반론을 지어낸다.
 *   리포트에는 실제 원인이 들어 있다 — LCP 로 잡힌 요소, 밀린 요소와 그 원인, 메인 스레드를
 *   막는 서드파티, 큰 리소스. 그리고 같은 URL 의 측정 5회가 서로 얼마나 다른지도.
 *   (2026-12: 비피젠 상품 12번은 CLS 가 0.05/0.17/0.42 로 갈렸고, lactomedi.com 은 팝업이
 *   LCP 요소로 잡히느냐에 따라 LCP 가 1초/10초로 갈렸다. 평균값만 보면 둘 다 보이지 않는다.)
 */

const fs = require("fs");
const path = require("path");

const RESULT_DIRS = [
  { device: "desktop", dir: process.env.LH_DESKTOP_DIR || path.join("results", "desktop") },
  { device: "mobile", dir: process.env.LH_MOBILE_DIR || path.join("results", "mobile") },
];

// "측정마다 갈린다" 고 표시할 기준. 같은 URL 의 측정 5회 안에서의 최대-최소.
const UNSTABLE_PERF_RANGE = 15; // 점
const UNSTABLE_CLS_RANGE = 0.1;
const UNSTABLE_LCP_RATIO = 2; // 최대가 최소의 2배 이상이고
const UNSTABLE_LCP_DIFF_MS = 2000; // 차이가 2초 이상

const normUrl = (u) => String(u || "").replace(/\/+$/, "").toLowerCase();
const keyOf = (device, url) => `${device}|${normUrl(url)}`;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// selector 는 끝쪽(밀린 요소 자신)이 정보다. swiper 등이 매 로드마다 새로 붙이는 임의 id 는
// 지워야 같은 요소가 측정마다 다른 요소로 세어지지 않는다.
const normSelector = (sel, n = 90) => {
  const t = String(sel || "").replace(/#([A-Za-z_-]*?)[0-9a-f]{8,}/g, "#$1*").replace(/\s+/g, " ").trim();
  return t.length > n ? `…${t.slice(-(n - 1))}` : t;
};
// 긴 URL 은 끝쪽(파일명)이 정보다.
const tailUrl = (u, n = 70) => {
  const t = String(u || "").replace(/^https?:\/\//, "").replace(/\?.*$/, "");
  return t.length > n ? `…${t.slice(-(n - 1))}` : t;
};

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

function extractRun(root) {
  const a = root.audits || {};
  const perf = num(root.categories?.performance?.score);

  // LCP 요소 + 단계별 시간 (Lighthouse 12: largest-contentful-paint-element)
  const lcpItems = a["largest-contentful-paint-element"]?.details?.items || [];
  const lcpNode = lcpItems[0]?.items?.[0]?.node;
  const phases = {};
  for (const p of lcpItems[1]?.items || []) {
    if (p?.phase && num(p.timing) != null) phases[p.phase] = Math.round(p.timing);
  }

  // 밀린 요소 (Lighthouse 12: layout-shifts, 구버전: layout-shift-elements)
  const shiftItems = a["layout-shifts"]?.details?.items || a["layout-shift-elements"]?.details?.items || [];
  const shifts = shiftItems
    .filter((s) => num(s.score) != null && s.score >= 0.01 && s.node?.selector)
    .map((s) => {
      const sub = (s.subItems?.items || [])[0] || {};
      const ex = sub.extra?.value ?? sub.extra;
      const causeDetail =
        typeof ex === "string" ? tailUrl(ex) : ex?.snippet ? clip(ex.snippet, 110) : ex?.url ? tailUrl(ex.url) : "";
      return {
        selector: normSelector(s.node.selector),
        score: s.score,
        cause: sub.cause || "",
        causeDetail,
      };
    });

  const thirdParty = (a["third-party-summary"]?.details?.items || [])
    .map((t) => ({
      name: typeof t.entity === "string" ? t.entity : t.entity?.text || "(unknown)",
      blockingMs: num(t.blockingTime) || 0,
    }))
    .filter((t) => t.blockingMs >= 30);

  const heavy = (a["total-byte-weight"]?.details?.items || [])
    .slice(0, 3)
    .map((r) => ({ url: tailUrl(r.url), kb: Math.round((num(r.totalBytes) || 0) / 1024) }));

  const blocking = (a["render-blocking-resources"]?.details?.items || [])
    .slice(0, 3)
    .map((r) => ({ url: tailUrl(r.url, 60), ms: Math.round(num(r.wastedMs) || 0) }))
    .filter((r) => r.ms >= 50);

  const unsized = (a["unsized-images"]?.details?.items || []).map((u) => tailUrl(u.url, 50));

  return {
    perf,
    lcp: num(a["largest-contentful-paint"]?.numericValue),
    cls: num(a["cumulative-layout-shift"]?.numericValue),
    tbt: num(a["total-blocking-time"]?.numericValue),
    lcpElement: lcpNode ? clip(lcpNode.snippet || lcpNode.selector, 130) : "",
    lcpPhases: phases,
    shifts,
    thirdParty,
    heavy,
    blocking,
    unsized,
  };
}

function loadRuns() {
  const byKey = new Map();
  for (const { device, dir } of RESULT_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      const data = readJsonSafe(path.join(dir, file));
      const root = data?.lhr?.categories ? data.lhr : data;
      if (!root || Array.isArray(root) || !root.categories || !root.audits) continue; // manifest 등은 건너뜀
      const url = root.requestedUrl || root.finalUrl;
      if (!url) continue;
      const k = keyOf(device, url);
      if (!byKey.has(k)) byKey.set(k, { device, url, runs: [] });
      byKey.get(k).runs.push(extractRun(root));
    }
  }
  return byKey;
}

const median = (arr) => {
  const s = arr.slice().sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const range = (arr) => (arr.length ? { min: Math.min(...arr), max: Math.max(...arr) } : null);

function summarizeUrl({ device, url, runs }) {
  const perfs = runs.map((r) => r.perf).filter((v) => v != null).map((v) => Math.round(v * 100));
  const lcps = runs.map((r) => r.lcp).filter((v) => v != null);
  const clss = runs.map((r) => r.cls).filter((v) => v != null);
  const tbts = runs.map((r) => r.tbt).filter((v) => v != null);

  // LCP 요소가 측정마다 같은지. 다르면 요소별 횟수와 그때의 LCP.
  const lcpMap = new Map();
  for (const r of runs) {
    if (!r.lcpElement) continue;
    if (!lcpMap.has(r.lcpElement)) lcpMap.set(r.lcpElement, { element: r.lcpElement, count: 0, lcps: [], phases: r.lcpPhases });
    const e = lcpMap.get(r.lcpElement);
    e.count++;
    if (r.lcp != null) e.lcps.push(r.lcp);
  }
  const lcpElements = [...lcpMap.values()]
    .sort((x, y) => y.count - x.count)
    .map((e) => ({ element: e.element, count: e.count, lcpMs: Math.round(median(e.lcps) ?? 0), phases: e.phases }));

  // 밀린 요소: 같은 selector 끼리 묶어 최대 점수와 등장 횟수.
  const shiftMap = new Map();
  for (const r of runs) {
    const seen = new Set();
    for (const s of r.shifts) {
      if (!shiftMap.has(s.selector)) shiftMap.set(s.selector, { selector: s.selector, max: 0, min: Infinity, runs: 0, cause: "", causeDetail: "" });
      const e = shiftMap.get(s.selector);
      e.max = Math.max(e.max, s.score);
      e.min = Math.min(e.min, s.score);
      if (!seen.has(s.selector)) {
        e.runs++;
        seen.add(s.selector);
      }
      if (!e.cause && s.cause) {
        e.cause = s.cause;
        e.causeDetail = s.causeDetail;
      }
    }
  }
  const shifts = [...shiftMap.values()].sort((x, y) => y.max - x.max).slice(0, 3);

  const tpMap = new Map();
  for (const r of runs) for (const t of r.thirdParty) {
    if (!tpMap.has(t.name)) tpMap.set(t.name, []);
    tpMap.get(t.name).push(t.blockingMs);
  }
  const thirdParty = [...tpMap.entries()]
    .map(([name, v]) => ({ name, blockingMs: Math.round(median(v)) }))
    .sort((x, y) => y.blockingMs - x.blockingMs)
    .slice(0, 4);

  const first = runs[0] || {};
  const pr = range(perfs), lr = range(lcps), cr = range(clss), tr = range(tbts);

  const unstable = [];
  if (pr && pr.max - pr.min >= UNSTABLE_PERF_RANGE) unstable.push(`Perf ${pr.min}~${pr.max}`);
  if (cr && cr.max - cr.min >= UNSTABLE_CLS_RANGE) unstable.push(`CLS ${cr.min.toFixed(2)}~${cr.max.toFixed(2)}`);
  if (lr && lr.min > 0 && lr.max / lr.min >= UNSTABLE_LCP_RATIO && lr.max - lr.min >= UNSTABLE_LCP_DIFF_MS) {
    unstable.push(`LCP ${(lr.min / 1000).toFixed(1)}~${(lr.max / 1000).toFixed(1)}s`);
  }
  if (lcpElements.length > 1) unstable.push("LCP 요소가 측정마다 다름");

  return {
    device,
    url,
    runCount: runs.length,
    perf: pr,
    lcpMs: lr && { min: Math.round(lr.min), max: Math.round(lr.max) },
    cls: cr && { min: Number(cr.min.toFixed(3)), max: Number(cr.max.toFixed(3)), values: clss.map((v) => Number(v.toFixed(2))).sort((x, y) => x - y) },
    tbtMs: tr && { min: Math.round(tr.min), max: Math.round(tr.max) },
    unstable,
    lcpElements,
    shifts: shifts.map((s) => ({ ...s, max: Number(s.max.toFixed(3)), min: Number(s.min.toFixed(3)) })),
    thirdParty,
    heavy: first.heavy || [],
    blocking: first.blocking || [],
    unsizedImages: first.unsized || [],
  };
}

/**
 * targets: [{ device, url }] — 근거를 뽑을 URL. 생략하면 리포트가 있는 URL 전부.
 * 리포트가 없으면(artifact 다운로드 실패 등) 빈 배열 — 호출 쪽은 근거 없이 진행한다.
 */
function buildEvidence(targets) {
  const byKey = loadRuns();
  if (!byKey.size) return [];
  const wanted = Array.isArray(targets) && targets.length
    ? targets.map((t) => byKey.get(keyOf(t.device, t.url))).filter(Boolean)
    : [...byKey.values()];
  const seen = new Set();
  const out = [];
  for (const g of wanted) {
    const k = keyOf(g.device, g.url);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(summarizeUrl(g));
  }
  return out;
}

function formatOne(e, compact) {
  const dev = e.device === "mobile" ? "Mobile" : "Desktop";
  const L = [`### [${dev}] ${e.url}`];
  const parts = [];
  if (e.perf) parts.push(`Perf ${e.perf.min}~${e.perf.max}`);
  if (e.lcpMs) parts.push(`LCP ${e.lcpMs.min}~${e.lcpMs.max}ms`);
  if (e.cls) parts.push(`CLS ${e.cls.values.join("/")}`);
  if (e.tbtMs) parts.push(`TBT ${e.tbtMs.min}~${e.tbtMs.max}ms`);
  L.push(`- 측정 ${e.runCount}회 범위: ${parts.join(", ")}`);
  if (e.unstable.length) L.push(`- ⚠ 측정마다 갈림: ${e.unstable.join(" / ")}`);
  for (const le of e.lcpElements.slice(0, 2)) {
    const ph = le.phases && Object.keys(le.phases).length
      ? ` [${Object.entries(le.phases).map(([k, v]) => `${k} ${v}ms`).join(", ")}]`
      : "";
    L.push(`- LCP 요소 (${le.count}/${e.runCount}회, 그때 LCP ${le.lcpMs}ms): ${le.element}${e.lcpElements.length === 1 ? ph : ""}`);
  }
  for (const s of e.shifts) {
    const sc = s.min === s.max ? `${s.max}` : `${s.min}~${s.max}`;
    const cause = s.cause ? ` — 원인(Lighthouse): ${s.cause}${s.causeDetail ? ` ${s.causeDetail}` : ""}` : "";
    L.push(`- 밀린 요소 (${s.runs}/${e.runCount}회, 점수 ${sc}): ${s.selector}${cause}`);
  }
  if (compact) return L.join("\n");
  if (e.thirdParty.length) L.push(`- 메인 스레드 차단 서드파티: ${e.thirdParty.map((t) => `${t.name} ${t.blockingMs}ms`).join(", ")}`);
  if (e.blocking.length) L.push(`- 렌더 차단 리소스: ${e.blocking.map((b) => `${b.url} ${b.ms}ms`).join(", ")}`);
  if (e.heavy.length) L.push(`- 가장 큰 리소스: ${e.heavy.map((h) => `${h.url} ${h.kb}KB`).join(", ")}`);
  if (e.unsizedImages.length) L.push(`- 크기 미지정 이미지 ${e.unsizedImages.length}개: ${e.unsizedImages.slice(0, 3).join(", ")}`);
  return L.join("\n");
}

// compact: 범위·변동·LCP 요소·밀린 요소까지만 (서드파티·리소스 목록 생략).
function formatEvidence(evidence, { compact = false } = {}) {
  return (evidence || []).map((e) => formatOne(e, compact)).join("\n\n");
}

module.exports = { buildEvidence, formatEvidence };

// 단독 실행: node build-ai-evidence.js [host 필터] — 프롬프트에 들어갈 근거를 그대로 출력.
if (require.main === module) {
  const filter = process.argv[2];
  const ev = buildEvidence().filter((e) => !filter || e.url.includes(filter));
  console.log(formatEvidence(ev));
  console.error(`\n(${ev.length} URLs)`);
}
