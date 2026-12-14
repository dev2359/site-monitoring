/**
 * generate-ai-suggestions.js
 * - input:  results/ai-input.json
 * - output: results/ai-suggestions.md
 *
 * OpenAI Responses API (recommended)
 * Node 18+ (global fetch)
 */

const fs = require("fs");
const path = require("path");
const { buildEvidence, formatEvidence } = require("./build-ai-evidence");

const IN_PATH = path.join("results", "ai-input.json");
const OUT_PATH = path.join("results", "ai-suggestions.md");
const APPLIED_PATH = process.env.APPLIED_ACTIONS_PATH || "applied-actions.md";
// evaluate-applied-actions.js 가 만든 코드 기반 효과 검증 결과 (있으면 fact 로 주입).
const APPLIED_EVAL_PATH = path.join("results", "applied-eval.json");
// AI 에 넘긴 측정 근거를 그대로 남긴다 (AI 답이 이상할 때 무엇을 보고 답했는지 확인용).
const EVIDENCE_OUT_PATH = path.join("results", "ai-evidence.md");

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

const MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const MAX_OUTPUT_TOKENS = Number(process.env.OPENAI_MAX_OUTPUT_TOKENS || 6000);

// applied-actions.md 에서 최근 N 주 분량만 AI 에 전달. 이 윈도 이전 기록은 자동 제외되어
// 시간이 지나면 자연스럽게 재제안 가능 (롤백/리팩토링으로 원상복귀된 경우 대비).
const APPLIED_WINDOW_WEEKS = parseInt(process.env.APPLIED_WINDOW_WEEKS || "12", 10);

function mustReadJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

// applied-actions.md 에서 `- [YYYY-MM-DD] ...` 형식 항목만 추출하고
// 최근 windowDays 일 이내 것만 남긴다. 헤더/설명/코드블록(```) 안 예시는 모두 제외.
function filterRecentAppliedActions(md, windowDays) {
  if (!md) return { kept: [], totalEntries: 0, droppedOld: 0 };
  const lines = md.split(/\r?\n/);
  const datePattern = /^\s*-\s*\[(\d{4})-(\d{2})-(\d{2})\]\s*(.*)$/;
  const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000;

  const kept = [];
  let totalEntries = 0;
  let droppedOld = 0;
  let inCodeBlock = false;

  for (const line of lines) {
    // ``` 만나면 코드블록 진입/탈출 — 코드블록 안의 라인은 예시로 간주.
    if (/^```/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    const m = line.match(datePattern);
    if (!m) continue;
    totalEntries++;
    const d = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d >= cutoff) {
      kept.push(line.trim());
    } else {
      droppedOld++;
    }
  }
  return { kept, totalEntries, droppedOld };
}

function writeText(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, "utf-8");
}

// 리포트에서 뽑은 측정 근거. slackTargets 는 전부 상세히, 나머지 문제 URL 은 측정마다 갈리는
// 것만 축약해서 넣는다 (전부 넣으면 프롬프트가 100KB 를 넘는다).
// 리포트를 못 읽으면 빈 문자열 — 근거 없이 기존 방식대로 진행한다.
function collectEvidence(input) {
  try {
    const targets = Array.isArray(input.slackTargets) ? input.slackTargets : [];
    const problems = Array.isArray(input.problems) ? input.problems : [];
    const k = (t) => `${t.device}|${String(t.url || "").replace(/\/+$/, "").toLowerCase()}`;
    const targetKeys = new Set(targets.map(k));
    const main = buildEvidence(targets.length ? targets : problems.slice(0, 6));
    const others = problems.filter((p) => !targetKeys.has(k(p)));
    const unstable = (others.length ? buildEvidence(others) : []).filter((e) => e.unstable.length > 0);
    return {
      mainText: formatEvidence(main),
      unstableText: formatEvidence(unstable, { compact: true }),
      mainCount: main.length,
      unstableCount: unstable.length,
      byKey: new Map(main.map((e) => [k(e), e])),
      main,
      all: [...main, ...unstable],
    };
  } catch (e) {
    console.warn("⚠️ 측정 근거 추출 실패 — 근거 없이 진행:", e?.message || e);
    return { mainText: "", unstableText: "", mainCount: 0, unstableCount: 0, byKey: new Map(), main: [], all: [] };
  }
}

const EVIDENCE_RULES = `규칙(반드시 지킬 것):
1. 원인과 액션은 위 근거에 나온 요소·리소스·수치를 *그대로 인용* 해서 쓴다 (예: 어떤 selector 가 밀리는지, 어떤 이미지가 LCP 요소인지, 어떤 서드파티가 몇 ms 막는지).
2. 근거에 없는 파일명·용량·라이브러리를 지어내지 말 것. 근거가 없는 URL 은 "리포트 근거 없음 — 원인 확인 필요" 라고 쓴다.
3. "⚠ 측정마다 갈림" 이 붙은 URL 은 그 사실을 첫 액션에서 먼저 말한다: 무엇이 갈리는지(값 범위), 갈리는 원인(LCP 요소가 바뀜 / 특정 요소가 밀렸다 안 밀렸다 함), 그것을 고정하는 방법.
4. "이미지 최적화", "스크립트 지연 로드" 같은 일반론만으로 된 액션 금지. 대상(요소/파일/서드파티 이름)이 없는 액션은 쓰지 말 것.
5. "▶ 판정" 줄은 코드가 내린 결론이고, "Top URL Actions" 의 각 URL 액션 맨 앞에 코드가 *직접* 써넣는다. 너는 판정을 다시 쓰지 말고, *그 URL 의* 판정과 근거를 해결하는 방법만 액션으로 쓴다 (2~3개, 판정 순서대로). 다른 URL 의 판정·근거를 가져다 쓰지 말 것 — URL 마다 원인이 다르다.
9. LCP 요소 줄에 "fetchpriority 이미 있음" 이라고 돼 있으면 fetchpriority 추가를 제안하지 말 것. "스크립트(…)가 요청" 이라고 돼 있으면 그 이미지를 HTML 에 직접 넣거나 preload 하는 쪽을 제안한다.
10. "TL;DR" 은 코드가 판정에서 뽑아 다시 쓴다. 형식만 맞춰 3줄을 쓰면 된다.
11. <img src="..."> 같은 HTML 태그를 쓰지 말 것. 요소는 파일명이나 selector 로 가리킨다.
12. "Top URL Actions" 의 액션은 Slack 에 그대로 실리고, " → " 에서 줄이 바뀐다. URL 마다 *2~3개*, "대상 → 할 일" 형태로 쓴다 (예: "thumb_71.jpg → HTML 에 직접 넣고 preload"). 파일은 대표 1~2개만 든다. "→ LCP 개선", "(CLS 감소)" 같은 기대 효과 꼬리말은 붙이지 않는다 — 어떤 지표인지는 판정이 이미 말한다.
8. 액션 줄에 "액션 1:" 같은 번호 머리말을 쓰지 말 것. "Per-site Diagnosis" 에서 같은 host 를 (Desktop)/(Mobile) 로 나눠 두 번 쓰지 말 것 — host 하나에 블록 하나.
6. 기대 효과는 어떤 metric 이 줄어드는지 *방향만* 쓴다. "CLS 0.26→0.05", "TBT 736ms→400ms" 처럼 근거에 없는 목표 수치를 만들지 말 것.
7. 근거의 각 줄은 서로 다른 사실이다. 섞지 말 것: "LCP 요소" 와 "가장 큰 리소스" 는 파일명이 같을 때만 같은 것이다. 밀린 요소의 "원인" 은 그 줄의 요소에만 해당한다. ms 는 시간이고 KB 는 용량이다.`;

function buildPrompt(input, appliedFiltered, appliedEval, evidence) {
  const warn = Math.round((input.thresholds?.warn ?? 0.8) * 100);
  const crit = Math.round((input.thresholds?.crit ?? 0.6) * 100);

  const targets = Array.isArray(input.slackTargets) ? input.slackTargets : [];
  const targetsBlock = targets.length > 0
    ? `

[Slack 노출 대상] — "Top URL Actions" 섹션은 아래 ${targets.length}개 URL 을 *정확히 이 순서로* 다룰 것. 빠뜨리거나 다른 URL 로 대체 금지.
${targets
  .map((t, i) => {
    const perf = typeof t.performance === "number" ? Math.round(t.performance * 100) : "?";
    const lcp = t.metrics?.lcp ? `${Math.round(t.metrics.lcp)}ms` : "?";
    const cls = typeof t.metrics?.cls === "number" ? t.metrics.cls.toFixed(3) : "?";
    const tbt = t.metrics?.tbt ? `${Math.round(t.metrics.tbt)}ms` : "?";
    const dev = t.device === "mobile" ? "Mobile" : "Desktop";
    return `${i + 1}. [${dev}] ${t.url} (Perf ${perf}, LCP ${lcp}, CLS ${cls}, TBT ${tbt})`;
  })
  .join("\n")}
`
    : "";

  // (A) 재제안 차단 — 최근 적용 목록과 동일/유사 작업은 새 액션으로 제안 금지.
  const appliedBlock = appliedFiltered && appliedFiltered.kept.length > 0
    ? `

지난 ${APPLIED_WINDOW_WEEKS}주 (약 ${APPLIED_WINDOW_WEEKS * 7}일) 동안 적용된 액션 (각 줄: \`- [YYYY-MM-DD] [host] 내용\`):
\`\`\`
${appliedFiltered.kept.join("\n")}
\`\`\`
규칙:
1. 위 목록에 있는 액션과 *동일/유사* 한 작업은 "개선 액션" 또는 "Top URL Actions" 의 새 액션으로 **제안하지 말 것** (이미 적용됨).
2. ${APPLIED_WINDOW_WEEKS}주 이전 기록은 이 목록에서 제외됨 — 그 시점 액션이라도 다시 제안 가능 (롤백/시간 경과에 따른 재제안 허용).
`
    : "";

  // (B) 코드가 계산한 효과 검증 결과 — AI 는 다시 판정하지 말고 그대로 사실로 인용.
  const evalResults = appliedEval && Array.isArray(appliedEval.results) ? appliedEval.results : [];
  const evalBlock = evalResults.length > 0
    ? `

[적용 액션 효과 검증 — 코드가 before/after metric 비교로 산출한 *확정 사실*]
${evalResults.map((r) => `- ${r.summaryLine}`).join("\n")}
규칙(반드시 지킬 것):
1. 위 검증 결과는 코드가 계산한 사실이다. **다시 판정하거나 ✅/⚠️/➖ 를 새로 만들지 말 것.**
2. 해당 host 의 "Per-site Diagnosis" 에서 위 사실을 *컨텍스트로만* 활용 (예: 효과 보인 액션은 "최근 X 가 효과 보이는 가운데..." 식으로 언급, 악화/미반영은 원인 재진단).
3. ✅(효과 보임) 으로 검증된 액션과 동일 metric 을 노린 *유사* 작업은 새로 제안하지 말 것.
4. ⚠️(악화/미반영) host 는 다른 원인 가설을 세워 *다른* 액션을 제안할 것.
`
    : "";

  const evidenceBlock = evidence && evidence.mainText
    ? `

[측정 근거 — Lighthouse 리포트에서 코드가 뽑은 *사실*. 같은 URL 을 여러 번 측정한 결과이며 "N/M회" 는 M회 중 N회에서 관찰됐다는 뜻]
${evidence.mainText}
${evidence.unstableText ? `
[그 밖에 측정마다 갈리는 문제 URL — 해당 host 의 "Per-site Diagnosis" 에서 언급할 것]
${evidence.unstableText}
` : ""}
${EVIDENCE_RULES}
`
    : "";

  return `
너는 Lighthouse/Core Web Vitals 기반 웹 성능 개선 컨설턴트다.
아래 JSON 은 여러 사이트의 측정 결과로 mobile/desktop URL 별 점수·metric 과 host 별 집계를 포함한다.
${targetsBlock}${appliedBlock}${evalBlock}${evidenceBlock}
목표:
- 일반론이 아니라 host/URL 단위로 구체적인 진단을 한다.
- 각 액션은 어떤 요소/리소스를 어떻게 바꾸면 어떤 metric(LCP/CLS/TBT/INP 등)이 어떻게 개선되는지 명시.
- 우선순위: CRIT(Perf<${crit}) > WARN(Perf<${warn}) > 그 외.
- 추정은 "가설" 로 명시하고 검증 방법 한 줄 덧붙이기.

출력 규칙(반드시 지킬 것):
- 아래의 정확한 Markdown 형식만 출력. 다른 텍스트(서론, 메타 설명) 금지.
- 섹션 제목과 헤더 레벨 변경 금지. (파서가 정확한 형식을 기대함)
- h3 의 형식도 반드시 지킬 것.

형식:

## TL;DR
- 가장 시급한 위험/패턴 3 줄 (각 1 줄, host 또는 metric 을 명시)

## Per-site Diagnosis
problemCount > 0 인 host 만 worst perf 순서로 최대 6 개. 각 host 는 정확히 아래 구조:

### {host}
- **현황:** Mobile {N} URLs avg Perf {n} / Desktop {N} URLs avg Perf {n} / avg LCP {n}s / 문제 URL {n}개
- **원인 가설:** host 공통 패턴 기반 1~3 줄
- **개선 액션:**
  - 액션 1 (어떤 metric 을 어떻게)
  - 액션 2
  - 액션 3 (선택)

## Top URL Actions
위 "Slack 노출 대상" 섹션에 명시된 URL 들을 *같은 순서로 빠짐없이* 다룬다. 만약 입력에 그 섹션이 없으면 fallback 으로 perf 가장 낮은 6 개. 각 URL 은 정확히 아래 구조:

### [{Device}] {url} (Perf {n})
- **메트릭:** LCP {n}ms, CLS {n}, TBT {n}ms
- **액션:**
  - 액션 1 (어떤 요소/리소스 → 어떤 작업 → 기대 효과 metric)
  - 액션 2
  - 액션 3
  - 액션 4 (선택)

여기서 Device 는 "Mobile" 또는 "Desktop", url 은 절대 URL 전체.

## Cross-cutting Recommendations
여러 사이트에 공통 적용 가능한 권장사항 2~3 개 (1~2 줄씩)

데이터(JSON):
${JSON.stringify(input, null, 2)}
`.trim();
}

// 제한시간 120초 + 일시 장애 시 1회 재시도.
// 평소 응답은 13~17초인데 2026-12-09 회차에 60초 안에 응답이 오지 않아 AI 제안이 통째로 빠졌다.
// 재시도 대상은 타임아웃·네트워크 오류·429·5xx 뿐이다. 4xx(키/요청 오류)는 다시 해도 같으므로 바로 던진다.
const OPENAI_TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS || 120_000);

function isTransientOpenAIError(err) {
  if (err?.name === "AbortError") return true; // 타임아웃
  if (err?.name === "TypeError") return true; // fetch failed (연결 끊김 등)
  return /OpenAI API error: (429|5\d\d)\b/.test(String(err?.message || ""));
}

async function callOpenAI(prompt) {
  try {
    return await callOpenAIOnce(prompt);
  } catch (err) {
    if (!isTransientOpenAIError(err)) throw err;
    console.log(`⚠️ OpenAI 일시 오류 → 10초 뒤 1회 재시도: ${err?.name || ""} ${err?.message || err}`);
    await new Promise((r) => setTimeout(r, 10_000));
    return await callOpenAIOnce(prompt);
  }
}

async function callOpenAIOnce(prompt) {
  if (!OPENAI_API_KEY) throw new Error("Missing OPENAI_API_KEY");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OPENAI_TIMEOUT_MS);

  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        // Responses API: 최신 권장 엔드포인트
        // output_text를 활용하면 결과 추출이 쉬움
        input: prompt,
        instructions:
          "Return concise, actionable recommendations. Follow the required Markdown section format exactly.",
        max_output_tokens: MAX_OUTPUT_TOKENS,
      }),
      signal: controller.signal,
    });

    const data = await res.json().catch(async () => {
      const t = await res.text();
      throw new Error(`Non-JSON response: ${t}`);
    });

    if (!res.ok) {
      const msg = data?.error?.message || JSON.stringify(data);
      throw new Error(`OpenAI API error: ${res.status} ${res.statusText} - ${msg}`);
    }

    if (typeof data.output_text === "string" && data.output_text.trim()) {
      return data.output_text.trim();
    }

    const chunks = [];
    for (const item of data.output || []) {
      for (const c of item.content || []) {
        if (c.type === "output_text" && typeof c.text === "string") chunks.push(c.text);
      }
    }
    return chunks.join("\n").trim();
  } finally {
    clearTimeout(timeout);
  }
}

// 1차 응답 markdown 의 "## Top URL Actions" 섹션에서 ### [Mobile|Desktop] URL 헤더만 추출.
// (device, url) 정규화된 키 집합을 반환 — slackTargets 와 비교용.
function extractRespondedKeys(md) {
  const keys = new Set();
  if (!md) return keys;
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s*Top URL Actions/i.test(l.trim()));
  if (start === -1) return keys;
  const normUrl = (u) => String(u || "").replace(/\/+$/, "").toLowerCase();
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^##\s+/.test(t)) break;
    const m = t.match(/^###\s*\[?(Mobile|Desktop|M|D)\]?\s+(\S.+?)\s*\(/i);
    if (m) {
      const dev = /^m/i.test(m[1]) ? "mobile" : "desktop";
      keys.add(`${dev}|${normUrl(m[2].trim())}`);
    }
  }
  return keys;
}

// 누락 URL 만 다루도록 짧은 retry 프롬프트 — TL;DR/Per-site/Cross-cutting 은 출력하지 않음.
function buildRetryPrompt(missing, evidence) {
  const k = (t) => `${t.device}|${String(t.url || "").replace(/\/+$/, "").toLowerCase()}`;
  const ev = evidence ? missing.map((t) => evidence.byKey.get(k(t))).filter(Boolean) : [];
  const evidenceBlock = ev.length
    ? `
[측정 근거 — Lighthouse 리포트에서 코드가 뽑은 *사실*]
${formatEvidence(ev)}

${EVIDENCE_RULES}
`
    : "";

  const listed = missing
    .map((t, i) => {
      const perf = typeof t.performance === "number" ? Math.round(t.performance * 100) : "?";
      const lcp = t.metrics?.lcp ? `${Math.round(t.metrics.lcp)}ms` : "?";
      const cls = typeof t.metrics?.cls === "number" ? t.metrics.cls.toFixed(3) : "?";
      const tbt = t.metrics?.tbt ? `${Math.round(t.metrics.tbt)}ms` : "?";
      const dev = t.device === "mobile" ? "Mobile" : "Desktop";
      return `${i + 1}. [${dev}] ${t.url} (Perf ${perf}, LCP ${lcp}, CLS ${cls}, TBT ${tbt})`;
    })
    .join("\n");

  return `
이전 응답에서 다음 ${missing.length}개 URL 을 빠뜨렸다. 아래 URL 들만 다뤄라.
TL;DR / Per-site Diagnosis / Cross-cutting Recommendations 섹션은 출력하지 말 것.
"## Top URL Actions" 헤더 한 줄 다음에 URL 별 블록만 출력.

대상 URL:
${listed}
${evidenceBlock}
형식 (정확히 지킬 것):

## Top URL Actions

### [{Device}] {url} (Perf {n})
- **메트릭:** LCP {n}ms, CLS {n}, TBT {n}ms
- **액션:**
  - 액션 1 (어떤 요소/리소스 → 어떤 작업 → 기대 효과 metric)
  - 액션 2
  - 액션 3
`.trim();
}

// 2차 응답의 URL 블록들만 추출해 1차 markdown 의 Top URL Actions 섹션 끝에 append.
function mergeTopUrlActions(md1, md2) {
  if (!md2) return md1;

  // md2 에서 ### 로 시작하는 URL 블록만 모음.
  const m2lines = md2.split(/\r?\n/);
  const blocks = [];
  let cur = [];
  let inSection = false;
  for (const line of m2lines) {
    if (/^###\s*\[/.test(line)) {
      if (cur.length) blocks.push(cur.join("\n").trimEnd());
      cur = [line];
      inSection = true;
    } else if (/^##\s+/.test(line)) {
      if (cur.length) blocks.push(cur.join("\n").trimEnd());
      cur = [];
      inSection = false;
    } else if (inSection) {
      cur.push(line);
    }
  }
  if (cur.length) blocks.push(cur.join("\n").trimEnd());
  if (blocks.length === 0) return md1;

  // md1 의 Top URL Actions 섹션 끝 위치 찾기.
  const m1lines = md1.split(/\r?\n/);
  const topIdx = m1lines.findIndex((l) => /^##\s*Top URL Actions/i.test(l.trim()));
  if (topIdx === -1) {
    return `${md1}\n\n## Top URL Actions\n\n${blocks.join("\n\n")}\n`;
  }
  let endIdx = m1lines.length;
  for (let i = topIdx + 1; i < m1lines.length; i++) {
    if (/^##\s+/.test(m1lines[i].trim())) {
      endIdx = i;
      break;
    }
  }
  const before = m1lines.slice(0, endIdx);
  // 끝쪽 빈 줄 정리.
  while (before.length && before[before.length - 1].trim() === "") before.pop();
  const after = m1lines.slice(endIdx);
  return [...before, "", blocks.join("\n\n"), "", ...after].join("\n");
}

// AI 액션 끝의 기대 효과 꼬리말을 뗀다: "… 지정 → CLS 감소", "… 적용(LCP 개선)".
// 어떤 지표 문제인지는 바로 위 판정(🔎)이 이미 말하고 있어, Slack 에서 줄만 늘린다.
// "대상 → 할 일" 의 "→" 는 건드리지 않는다 — 꼬리가 짧고 지표 이름으로 된 것만 뗀다.
function stripEffectTail(line) {
  const METRIC = "(?:LCP|CLS|TBT|INP|FCP|SI|성능|측정|렌더|체감)";
  const VERB = "(?:개선|감소|단축|안정화?|향상|완화|최소화|절감|줄임|저감)";
  return line
    .replace(new RegExp(`\\s*(?:→|->|⇒)\\s*[^→()]{0,28}${VERB}[^→()]{0,12}\\s*$`), (m) => (new RegExp(METRIC).test(m) ? "" : m))
    .replace(new RegExp(`\\s*\\((?:메트릭:\\s*)?[^()]{0,24}${METRIC}[^()]{0,12}${VERB}[^()]{0,8}\\)\\s*$`), "")
    .replace(/\s+$/, "");
}

// 코드가 만든 판정을 "Top URL Actions" 의 각 URL 액션 맨 앞에 써넣는다 (🔎 표시).
// AI 가 붙인 "액션 1:" 머리말도 여기서 지운다.
function injectVerdicts(md, evidence) {
  const byKey = evidence?.byKey;
  const lines = String(md).split(/\r?\n/);
  const out = [];
  let inTop = false;
  let key = null;
  let injected = 0;
  for (const raw of lines) {
    const t = raw.trim();
    if (/^##\s+/.test(t)) inTop = /^##\s+Top URL Actions/i.test(t);
    if (inTop) {
      const h3 = t.match(/^###\s*\[?(\w+)\]?\s+(\S+)/);
      if (h3) key = `${h3[1].toLowerCase().startsWith("m") ? "mobile" : "desktop"}|${h3[2].replace(/\/+$/, "").toLowerCase()}`;
      const stripped = t.replace(/\*\*/g, "");
      if (/^[-*•]?\s*(액션|Actions?)\s*:?\s*$/i.test(stripped)) {
        out.push(raw);
        const ev = byKey && key ? byKey.get(key) : null;
        for (const v of (ev?.verdicts || []).slice(0, 3)) {
          out.push(`  - 🔎 ${v}`);
          injected++;
        }
        continue;
      }
    }
    if (inTop && /^\s*[-*•]\s+🔎/.test(raw)) continue; // AI 가 판정을 흉내 내 쓴 줄은 버린다 (판정은 코드만 쓴다)
    let line = raw.replace(/^(\s*[-*•]\s+)액션\s*\d+\s*[:.]\s*/, "$1");
    if (inTop && /^\s+[-*•]\s+/.test(line)) line = stripEffectTail(line);
    out.push(line);
  }
  return { md: out.join("\n"), injected };
}

// TL;DR 을 코드 판정으로 다시 쓴다. Perf 가 낮은 순으로 host 마다 한 줄(최대 3줄), 그 URL 에서
// 가장 심각한 판정 하나. AI 가 쓴 TL;DR 은 "다수 host 에서 LCP·CLS·TBT 저하 심각" 같은 문장이었다.
function rewriteTldr(md, evidence, input) {
  const perfOf = new Map(
    (Array.isArray(input.slackTargets) ? input.slackTargets : []).map((t) => [
      `${t.device}|${String(t.url || "").replace(/\/+$/, "").toLowerCase()}`,
      typeof t.performance === "number" ? Math.round(t.performance * 100) : null,
    ])
  );
  const k = (e) => `${e.device}|${String(e.url || "").replace(/\/+$/, "").toLowerCase()}`;
  const cands = (evidence?.main || [])
    .filter((e) => (e.verdictItems || []).length > 0)
    .map((e) => ({ e, perf: perfOf.get(k(e)) ?? (e.perf ? Math.round((e.perf.min + e.perf.max) / 2) : 100) }))
    .sort((x, y) => x.perf - y.perf);
  const seen = new Set();
  const bullets = [];
  for (const { e, perf } of cands) {
    let host = "", pathName = "";
    try { const u = new URL(e.url); host = u.host; pathName = u.pathname + u.search; } catch { continue; }
    if (seen.has(host)) continue;
    seen.add(host);
    const top = e.verdictItems.slice().sort((x, y) => y.severity - x.severity)[0];
    const tail = pathName.length > 26 ? `/…${pathName.slice(-22)}` : pathName;
    const where = pathName && pathName !== "/" ? `${host}${tail}` : host;
    bullets.push(`- ${where} (${e.device === "mobile" ? "Mobile" : "Desktop"}, Perf ${perf}): ${top.text}`);
    if (bullets.length >= 3) break;
  }
  if (!bullets.length) return { md, rewritten: false };

  const lines = String(md).split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+TL;DR/i.test(l.trim()));
  if (start < 0) return { md: `## TL;DR\n${bullets.join("\n")}\n\n${md}`, rewritten: true };
  let end = lines.findIndex((l, i) => i > start && /^##\s+/.test(l.trim()));
  if (end < 0) end = lines.length;
  return { md: [...lines.slice(0, start + 1), ...bullets, "", ...lines.slice(end)].join("\n"), rewritten: true };
}

// AI 가 쓴 줄 가운데 프롬프트에 없던 파일명을 인용한 줄을 지운다 ("main.js 등에서…" 같은 것).
// 파일명만 본다 — 문장의 옳고 그름은 판단하지 않는다. 판정(🔎)을 써넣기 전에 돌린다.
// 대조 범위는 *그 host 의 근거* 다. 전체 프롬프트와 대조하면 다른 사이트의 파일명을 가져다 쓴
// 줄이 통과한다 (다른 host 의 LCP 요청 스크립트가 마침 main.js 였다).
function dropUngroundedBullets(md, evidence, fallbackText) {
  const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return ""; } };
  const byHost = new Map();
  for (const e of evidence?.all || []) {
    const h = hostOf(e.url);
    byHost.set(h, `${byHost.get(h) || ""}\n${formatEvidence([e])}`.toLowerCase());
  }
  const globalGround = String(fallbackText).toLowerCase();
  let ground = globalGround;
  const FILE_RE = /[\w.\-%]+\.(?:js|css|png|jpe?g|webp|gif|svg|woff2?|mp4|php)\b/gi;
  const known = (name) => {
    const n = name.toLowerCase().replace(/^[.\-%]+/, ""); // "...file.jpg" 처럼 줄임표가 붙은 것
    if (!n || ground.includes(n)) return true;
    // AI 가 줄임표를 "..." 로 쓴 줄인 이름(305d5152...595be.jpg): 앞뒤 조각이 모두 근거에 있으면 인정
    const parts = n.split(/\.{2,}|…/).filter((p) => p.length >= 3);
    if (parts.length >= 2 && parts.every((p) => ground.includes(p))) return true;
    const stem = n.replace(/\.[a-z0-9]+$/, "");
    return stem.length >= 12 && ground.includes(stem.slice(0, 16)); // Lighthouse 가 자른 이름
  };
  const dropped = [];
  const out = [];
  for (const raw of String(md).split(/\r?\n/)) {
    const t = raw.trim();
    if (/^##\s+/.test(t)) ground = globalGround;
    const h3 = t.match(/^###\s+(?:\[\w+\]\s+)?(\S+)/);
    if (h3) {
      const h = /^https?:/i.test(h3[1]) ? hostOf(h3[1]) : h3[1].toLowerCase();
      ground = byHost.get(h) || globalGround;
    }
    const isBullet = /^\s*[-*•]\s+/.test(raw);
    const isField = /^\s*[-*•]\s+\*\*/.test(raw); // "- **현황:**" 같은 항목 머리는 건드리지 않는다
    if (isBullet && !isField) {
      const bad = (raw.match(FILE_RE) || []).filter((nm) => !known(nm));
      if (bad.length) {
        dropped.push({ line: raw.trim(), files: bad });
        continue;
      }
    }
    out.push(raw);
  }
  return { md: out.join("\n"), dropped };
}

// AI 가 액션에 쓴 `<img src="...">` 같은 HTML 태그를 코드 표기(백틱)로 감싼다.
// 그대로 두면 GitHub Job Summary 가 진짜 이미지로 그리려다 깨진 이미지(엑박)를 보여준다.
function neutralizeHtmlTags(md) {
  return String(md)
    .split(/\r?\n/)
    .map((line) =>
      line
        .split("`")
        .map((seg, i) => (i % 2 === 0 ? seg.replace(/<\/?[a-zA-Z][^<>\n]*>/g, (m) => `\`${m}\``) : seg))
        .join("`")
    )
    .join("\n");
}

function fallbackMarkdown(err) {
  return `# AI Suggestions (fallback)

## TL;DR
- OpenAI 호출 실패로 자동 진단을 생성하지 못했습니다.
- 원인: \`${String(err.message || err)}\`
- Job Summary / Lighthouse 리포트 기반으로 수동 확인이 필요합니다.

## Per-site Diagnosis
_(AI 호출 실패로 host 별 진단을 생성하지 못함)_

## Top URL Actions
_(AI 호출 실패로 URL 별 액션을 생성하지 못함)_

## Cross-cutting Recommendations
- 문제 URL 상위부터 waterfall/coverage 로 병목 리소스 식별
- hero 이미지 최적화(사이즈/포맷/priority) + 캐시 정책 점검
- 3rd-party 스크립트 지연 로드/제거 + 번들 분할/트리쉐이킹
`;
}

async function main() {
  const input = mustReadJson(IN_PATH);

  const slim = {
    generatedAt: input.generatedAt,
    thresholds: input.thresholds,
    overall: input.overall,
    problems: Array.isArray(input.problems) ? input.problems : undefined,
    byHost: input.byHost,
    // slackTargets 는 buildPrompt 의 [Slack 노출 대상] 강제 지시에 필수 — 빠지면 AI 가
    // 자유롭게 URL 을 고르게 되어 slackTargets 와 어긋난 응답이 나온다.
    slackTargets: Array.isArray(input.slackTargets) ? input.slackTargets : undefined,
  };

  let appliedFiltered = null;
  if (fs.existsSync(APPLIED_PATH)) {
    try {
      const md = fs.readFileSync(APPLIED_PATH, "utf-8");
      const windowDays = APPLIED_WINDOW_WEEKS * 7;
      appliedFiltered = filterRecentAppliedActions(md, windowDays);
      console.log(
        `ℹ️ applied-actions: total=${appliedFiltered.totalEntries}, kept(last ${APPLIED_WINDOW_WEEKS}w)=${appliedFiltered.kept.length}, droppedOld=${appliedFiltered.droppedOld}`
      );
    } catch (e) {
      console.warn(`⚠️ Failed to read ${APPLIED_PATH}:`, e?.message || e);
    }
  }

  // 코드 기반 효과 검증 결과 (evaluate-applied-actions.js 산출). 있으면 fact 로 주입.
  let appliedEval = null;
  if (fs.existsSync(APPLIED_EVAL_PATH)) {
    try {
      appliedEval = JSON.parse(fs.readFileSync(APPLIED_EVAL_PATH, "utf-8"));
      const n = Array.isArray(appliedEval.results) ? appliedEval.results.length : 0;
      console.log(`ℹ️ applied-eval: ${n}건 (counts=${JSON.stringify(appliedEval.counts || {})})`);
    } catch (e) {
      console.warn(`⚠️ Failed to read ${APPLIED_EVAL_PATH}:`, e?.message || e);
    }
  } else {
    console.log(`ℹ️ ${APPLIED_EVAL_PATH} 없음 — 효과 검증 블록 생략 (evaluate-applied-actions.js 미실행)`);
  }

  const evidence = collectEvidence(input);
  if (evidence.mainCount > 0) {
    writeText(
      EVIDENCE_OUT_PATH,
      `# AI 에 넘긴 측정 근거\n\n${evidence.mainText}${evidence.unstableText ? `\n\n---\n\n## 그 밖에 측정마다 갈리는 문제 URL\n\n${evidence.unstableText}` : ""}\n`
    );
    console.log(`ℹ️ 측정 근거: 상세 ${evidence.mainCount}개 URL + 변동 큰 URL ${evidence.unstableCount}개 → ${EVIDENCE_OUT_PATH}`);
  } else {
    console.log("ℹ️ 측정 근거 없음 (리포트를 읽지 못함) — 점수/지표만으로 진행");
  }

  const prompt = buildPrompt(slim, appliedFiltered, appliedEval, evidence);

  try {
    let md = await callOpenAI(prompt);

    // AI 가 프롬프트의 "slackTargets N개 모두 다뤄라" 지시를 무시하고 일부 URL 을 빠뜨리는 경우가 있어,
    // 응답에서 누락된 항목을 식별해 *누락된 URL 만* 한 번 더 요청 → 1차 결과에 병합.
    // 재호출도 누락되면 placeholder 처리는 build-slack-payload.js 가 담당.
    const slackTargets = Array.isArray(input.slackTargets) ? input.slackTargets : [];
    if (slackTargets.length > 0) {
      const normUrl = (u) => String(u || "").replace(/\/+$/, "").toLowerCase();
      const responded = extractRespondedKeys(md);
      const missing = slackTargets.filter(
        (t) => !responded.has(`${t.device}|${normUrl(t.url)}`)
      );

      if (missing.length > 0) {
        console.warn(
          `⚠️ AI 가 slackTargets 중 ${missing.length}/${slackTargets.length} 개 빠뜨림 → retry`
        );
        missing.forEach((t) => console.warn(`   - [${t.device}] ${t.url}`));

        try {
          const retryPrompt = buildRetryPrompt(missing, evidence);
          const md2 = await callOpenAI(retryPrompt);
          const merged = mergeTopUrlActions(md, md2);
          const responded2 = extractRespondedKeys(merged);
          const stillMissing = slackTargets.filter(
            (t) => !responded2.has(`${t.device}|${normUrl(t.url)}`)
          );
          console.log(
            `   retry 결과: ${missing.length - stillMissing.length}/${missing.length} 회복, 잔여 누락 ${stillMissing.length}`
          );
          md = merged;
        } catch (retryErr) {
          console.warn(
            `⚠️ retry 호출 실패 — 1차 결과 그대로 사용: ${retryErr?.message || retryErr}`
          );
        }
      } else {
        console.log(`✅ slackTargets ${slackTargets.length}개 모두 응답에 포함`);
      }
    }

    // 순서: 근거 없는 파일명을 쓴 AI 줄 제거 → 코드 판정 써넣기 → TL;DR 다시 쓰기.
    const grounded = dropUngroundedBullets(md, evidence, prompt);
    md = grounded.md;
    if (grounded.dropped.length) {
      console.warn(`⚠️ 프롬프트에 없는 파일명을 인용한 AI 줄 ${grounded.dropped.length}개 제거:`);
      grounded.dropped.forEach((d) => console.warn(`   - [${d.files.join(", ")}] ${d.line.slice(0, 140)}`));
    }
    const inj = injectVerdicts(md, evidence);
    md = inj.md;
    const tl = rewriteTldr(md, evidence, input);
    md = tl.md;
    console.log(`ℹ️ TL;DR ${tl.rewritten ? "코드 판정으로 다시 씀" : "AI 출력 유지 (판정 없음)"}`);
    md = neutralizeHtmlTags(md);
    console.log(`ℹ️ 코드 판정 ${inj.injected}줄을 Top URL Actions 에 써넣음`);

    const out = md.includes("## TL;DR") ? md : `# AI Suggestions\n\n${md}`;
    writeText(OUT_PATH, out);
    console.log(`✅ AI suggestions written: ${OUT_PATH}`);
  } catch (err) {
    console.error("❌ OpenAI failed:", err);
    writeText(OUT_PATH, fallbackMarkdown(err));
    process.exit(0);
  }
}

main();
