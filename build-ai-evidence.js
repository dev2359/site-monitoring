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

// 요소 snippet 의 src / data-background-image 에서 host 를 뽑는다. 상대 경로면 "" (= 자기 도메인).
function srcHostOf(snippet) {
  const m = String(snippet || "").match(/(?:\bsrc|data-background-image|data-src)="(?:https?:)?\/\/([^\/"]+)/i);
  return m ? m[1].toLowerCase() : "";
}

const CAUSE_KO = {
  "Media element lacking an explicit size": "크기 미지정",
  "Web font loaded": "웹폰트",
  "Injected iframe": "나중에 삽입된 iframe",
};

// 요소 snippet → 사람이 알아볼 짧은 이름. src 가 있으면 파일명, 없으면 태그+class.
function shortElement(snippet) {
  const s = String(snippet || "");
  const m = s.match(/(?:\bsrc|data-background-image|data-src|srcset)="([^"\s?]+)/i);
  if (m) return m[1].replace(/…$/, "").split("/").filter(Boolean).pop().slice(0, 50);
  if (!s.startsWith("<")) return s.replace(/^…/, "").split("/").pop().slice(0, 60);
  const t = s.match(/^<(\w+)(?:[^>]*\bclass="([^"]*)")?/);
  return t ? `<${t[1]}${t[2] ? `.${t[2].trim().split(/\s+/).slice(0, 2).join(".")}` : ""}>` : clip(s, 50);
}

// selector 의 마지막 마디만 (이름 없는 "div.xans-element-" 로 끝나면 그 앞 마디까지).
function shortSelector(sel) {
  const parts = String(sel || "").replace(/^…/, "").split(" > ");
  const last = parts[parts.length - 1] || "";
  return /xans-element-$|^div$|^span$|^td$|^tr\b/.test(last) && parts.length > 1 ? parts.slice(-2).join(" > ") : last;
}

const PHASE_SHORT = { TTFB: "서버 응답", "Load Delay": "요청 지연", "Load Time": "다운로드", "Render Delay": "렌더 지연" };
const TP_SHORT = { "Google Tag Manager": "GTM", "Google Analytics": "GA", "Google/Doubleclick Ads": "Google Ads" };

// 긴 파일명(해시)은 앞뒤만 남긴다: 9403ae8dc9d914ff88adf938b89580b1.jpg → 9403ae8d…580b1.jpg
function shortName(name) {
  const s = String(name || "");
  if (s.length <= 30 || /[\s()<]/.test(s)) return s;
  const ext = (s.match(/\.[a-z0-9]{2,5}$/i) || [""])[0];
  return `${s.slice(0, 8)}…${s.slice(-(5 + ext.length))}`;
}

const PHASE_KO = {
  TTFB: "서버 응답",
  "Load Delay": "이미지 요청이 늦게 시작됨",
  "Load Time": "다운로드가 오래 걸림",
  "Render Delay": "받고도 화면에 그려지기까지 대기 (스크립트·폰트·CSS)",
};

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

// Lighthouse 는 snippet 의 긴 속성값을 "…" 로 자른다 (파일명이 "…89580b1.j" 로 끝난다).
// 네트워크 요청 목록에서 같은 경로로 시작하는 요청을 찾아 전체 파일명을 복원하고,
// 그 이미지를 누가 요청하게 만들었는지(HTML 파서 / 스크립트)도 함께 본다.
function resolveLcpImage(a, lcpNode) {
  const snippet = lcpNode?.snippet || "";
  const fallback = { name: lcpNode ? shortElement(snippet || lcpNode.selector) : "", initiator: "" };
  const m = snippet.match(/(?:\bsrc|data-background-image|data-src)="([^"]+)"/i);
  if (!m) return fallback;
  const part = m[1].replace(/&amp;.*$/, "").replace(/\?.*$/, "").replace(/…$/, "").replace(/^https?:/, "").replace(/^\/\//, "");
  if (part.length < 8) return fallback;
  const reqs = a["network-requests"]?.details?.items || [];
  const hit = reqs.find((r) => typeof r.url === "string" && r.url.includes(part));
  const name = hit ? hit.url.replace(/\?.*$/, "").split("/").filter(Boolean).pop().slice(0, 60) : fallback.name;

  let initiator = "";
  const path = a["prioritize-lcp-image"]?.details?.debugData?.initiatorPath;
  if (Array.isArray(path) && path.length >= 2 && typeof path[0]?.url === "string" && path[0].url.includes(part)) {
    const by = String(path[1]?.url || "").replace(/\?.*$/, "").split("/").filter(Boolean).pop() || "";
    initiator = path[0].initiatorType === "script" ? `스크립트(${by.slice(0, 40)})가 요청` : path[0].initiatorType === "parser" ? "HTML 에 직접 있음" : "";
  }
  return { name, initiator };
}

function extractRun(root) {
  const a = root.audits || {};
  const perf = num(root.categories?.performance?.score);

  // LCP 요소 + 단계별 시간 (Lighthouse 12: largest-contentful-paint-element)
  const lcpItems = a["largest-contentful-paint-element"]?.details?.items || [];
  const lcpNode = lcpItems[0]?.items?.[0]?.node;
  const lcpInfo = resolveLcpImage(a, lcpNode);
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
    lcpSrcHost: srcHostOf(lcpNode?.snippet),
    lcpName: lcpInfo.name,
    lcpHasFetchPriority: /fetchprior/i.test(lcpNode?.snippet || ""),
    // loading="lazy" 뿐 아니라 lozad 같은 지연 로더(class 에 lazy/lozad, data-src·data-background-image)도 본다.
    lcpLazy:
      /loading="lazy"|class="[^"]*\b(lozad|lazy\w*)\b|data-background-image=/i.test(lcpNode?.snippet || "") ||
      a["lcp-lazy-loaded"]?.score === 0,
    lcpInitiator: lcpInfo.initiator,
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
    if (!lcpMap.has(r.lcpElement)) lcpMap.set(r.lcpElement, { element: r.lcpElement, count: 0, lcps: [], phases: r.lcpPhases, srcHost: r.lcpSrcHost, name: r.lcpName, hasFetchPriority: r.lcpHasFetchPriority, lazy: r.lcpLazy, initiator: r.lcpInitiator });
    const e = lcpMap.get(r.lcpElement);
    e.count++;
    if (r.lcp != null) e.lcps.push(r.lcp);
  }
  const lcpElements = [...lcpMap.values()]
    .sort((x, y) => y.count - x.count)
    .map((e) => ({ element: e.element, count: e.count, lcpMs: Math.round(median(e.lcps) ?? 0), phases: e.phases, srcHost: e.srcHost, name: e.name, hasFetchPriority: e.hasFetchPriority, lazy: e.lazy, initiator: e.initiator }));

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
  // 주범 순서: 최대 점수 × 등장 비율. 5회 중 1회만 크게 밀린 요소보다 매번 밀리는 요소가 앞에 온다.
  const weight = (s) => s.max * (s.runs / Math.max(runs.length, 1));
  const shifts = [...shiftMap.values()].sort((x, y) => weight(y) - weight(x)).slice(0, 3);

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

  // ── 판정: 코드가 내리는 결론. generate-ai-suggestions.js 가 리포트의 URL 별 액션 맨 앞에
  //    *그대로* 써넣는다 (AI 를 거치지 않는다).
  //    근거만 주고 판단을 맡겼더니 gpt-4.1-mini 가 핵심(LCP 요소가 팝업으로 바뀜)을 빼먹었고,
  //    판정을 프롬프트로 넘겨 옮겨 쓰게 했더니 다른 URL 의 판정을 가져다 썼다 (2026-12-10 preview 2회).
  const verdictItems = []; // { text, severity } — severity 는 TL;DR 에서 URL 의 대표 판정을 고르는 데 쓴다
  const verdicts = { push: (text, severity = 0) => verdictItems.push({ text, severity }) };
  let pageHost = "";
  try { pageHost = new URL(url).host.toLowerCase(); } catch {}
  const N = runs.length;
  const sec = (ms) => `${(ms / 1000).toFixed(1)}초`;
  const baseHost = pageHost.replace(/^(www|m)\./, "");
  const isExternal = (h) => !!h && !!pageHost && h !== pageHost && !h.endsWith(`.${baseHost}`) && h !== baseHost;
  const elName = (le) => (isExternal(le.srcHost) ? `외부 이미지(${le.srcHost})` : le.name || shortElement(le.element));

  // 판정은 "**제목** — 설명" 형태로 쓴다. Slack 에서는 build-slack-payload.js 가 " — " 에서
  // 줄을 바꿔 제목 줄과 설명 줄로 보여준다 (한 줄로 이으면 150자를 넘어 읽기 어려웠다. 2026-12-10).
  if (lcpElements.length > 1) {
    const slow = lcpElements.slice().sort((x, y) => y.lcpMs - x.lcpMs)[0];
    const fast = lcpElements.slice().sort((x, y) => x.lcpMs - y.lcpMs)[0];
    if (slow.lcpMs >= fast.lcpMs * 1.5 && slow.lcpMs - fast.lcpMs >= 1500) {
      const nm = (le) => (isExternal(le.srcHost) ? `팝업/외부 이미지(${le.srcHost})` : shortName(elName(le)));
      verdicts.push(
        `**LCP 요소가 측정마다 바뀜** — ${slow.count}/${N}회 ${nm(slow)} ${sec(slow.lcpMs)}, ${fast.count}/${N}회 ${nm(fast)} ${sec(fast.lcpMs)}${isExternal(slow.srcHost) ? " · 팝업/위젯이 LCP 를 가로채는 것" : ""}`,
        (slow.lcpMs - fast.lcpMs) / 1000
      );
    }
  } else if (lcpElements.length === 1) {
    const le = lcpElements[0];
    const ph = Object.entries(le.phases || {}).sort((x, y) => y[1] - x[1])[0];
    const total = Object.values(le.phases || {}).reduce((s, v) => s + v, 0);
    if (ph && total >= 2500 && ph[1] / total >= 0.5) {
      const notes = [PHASE_KO[ph[0]] || ph[0]];
      if (ph[0] === "Load Delay") {
        if (/^스크립트/.test(le.initiator || "")) notes.push(le.initiator);
        if (le.lazy) notes.push("지연 로딩 대상(lazy/lozad)");
        if (le.hasFetchPriority) notes.push("fetchpriority 는 이미 있음 — 우선순위가 아니라 요청 시작 시점이 문제");
      }
      verdicts.push(
        `**LCP ${sec(total)} 중 ${sec(ph[1])}가 ${PHASE_SHORT[ph[0]] || ph[0]}** — ${shortName(elName(le))}: ${notes.join(" · ")}`,
        ph[1] / 1000
      );
    }
  }

  const topShift = shifts[0];
  if (topShift && cr && cr.max >= 0.1) {
    const how = topShift.max - topShift.min >= 0.1
      ? `측정마다 ${topShift.min.toFixed(2)}~${topShift.max.toFixed(2)} 로 다르게 밀림 (CLS 가 갈리는 이유)`
      : topShift.runs < N
        ? `${topShift.runs}/${N}회만 ${topShift.max.toFixed(2)} 밀림`
        : `매번 ${topShift.max.toFixed(2)} 밀림`;
    const cause = topShift.cause
      ? `원인: ${CAUSE_KO[topShift.cause] || topShift.cause}${topShift.causeDetail ? ` ${shortName(shortElement(topShift.causeDetail))}` : (CAUSE_KO[topShift.cause] === "크기 미지정" ? " 이미지/미디어 (어느 것인지는 Lighthouse 가 특정 안 함)" : "")}`
      : "원인 미특정(위쪽에 늦게 끼어드는 요소 확인 필요)";
    verdicts.push(`**CLS 주범 ${shortSelector(topShift.selector)}** — ${how} · ${cause}`, topShift.max * 20);
  }

  const tpSum = thirdParty.reduce((s, t) => s + t.blockingMs, 0);
  if (tr && median(tbts) >= 300 && tpSum > 0) {
    verdicts.push(
      `**TBT ${Math.round(median(tbts))}ms 중 서드파티 ${tpSum}ms** — ${thirdParty.map((t) => `${t.name} ${t.blockingMs}ms`).join(", ")}`,
      median(tbts) / 100
    );
  }

  return {
    device,
    url,
    verdicts: verdictItems.map((v) => v.text),
    verdictItems,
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
  for (const v of e.verdicts || []) L.push(`- ▶ 판정: ${v}`);
  for (const le of e.lcpElements.slice(0, 2)) {
    const ph = le.phases && Object.keys(le.phases).length
      ? ` [${Object.entries(le.phases).map(([k, v]) => `${k} ${v}ms`).join(", ")}]`
      : "";
    const facts = [le.name && `파일 ${le.name}`, le.initiator, le.hasFetchPriority && "fetchpriority 이미 있음", le.lazy && "지연 로딩 대상(lazy/lozad)"].filter(Boolean);
    L.push(`- LCP 요소 (${le.count}/${e.runCount}회, 그때 LCP ${le.lcpMs}ms): ${le.element}${e.lcpElements.length === 1 ? ph : ""}${facts.length ? ` (${facts.join(" / ")})` : ""}`);
  }
  for (const s of e.shifts) {
    const sc = s.min === s.max ? `${s.max}` : `${s.min}~${s.max}`;
    const cause = s.cause ? ` — 원인(Lighthouse): ${s.cause}${s.causeDetail ? ` ${s.causeDetail}` : ""}` : "";
    const star = s === e.shifts[0] && e.shifts.length > 1 ? "★가장 큼 " : "";
    L.push(`- 밀린 요소 ${star}(${s.runs}/${e.runCount}회, 점수 ${sc}): ${s.selector}${cause}`);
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
