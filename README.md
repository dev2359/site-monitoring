# Site Monitoring (Lighthouse CI + GitHub Actions + OpenAI + Slack)

이 저장소는 여러 사이트 URL을 주기적으로 Lighthouse로 측정하고, 결과를 요약/비교/알림까지 자동화하는 모니터링 파이프라인입니다.

## 개요

- Desktop / Mobile을 분리 측정
- URL별 다회 측정(run) 후 집계 (trimmed mean)
- 결과를 `results/summary.json`으로 통합
- 히스토리 스냅샷(`history/*.json`) 누적
- 3개월 비교 테이블 + WoW(주간) 비교 + 회귀 보고서 생성
- OpenAI 기반 사이트별/URL별 개선 액션 자동 제안 (이미 적용한 액션은 효과 검증으로 전환)
- Slack 채널에 메인 + 스레드 분리 발송, 호스트별 담당자 자동 멘션
- Slack 리포트의 URL 블록 "✅ 액션 기록" 버튼 또는 Message Shortcut 으로 "적용한 액션"을 GitHub 에 자동 커밋 → 다음 실행부터 재제안 방지

## 저장소 구조

### 워크플로

- `.github/workflows/lighthouse.yml`: 전체 실행 워크플로 (스케줄 + 수동)
- `.github/workflows/slack-test-send.yml`: Lighthouse 측정을 **스킵**하고 마지막 history 스냅샷으로 Slack 메시지만 재발송 — 리포트 포맷 검증용
- `.github/workflows/slack-delete.yml`: ts 입력받아 봇이 보낸 Slack 메시지 삭제 (메인/스레드 여러 ts 콤마 구분 가능)
- `.github/workflows/railway-healthcheck.yml`: Railway 의 `slack-applied-action` 서비스 `/health` 를 매일 1회 ping. 실패 시 Slack webhook 으로 알림 — 액션 기록이 조용히 누락되는 상황 방지
- `.github/workflows/history-compact.yml`: `history/` 의 오래된 스냅샷을 *주별 1개* 로 정리. **기본 dry-run** (목록만 Job Summary 출력), 수동 실행에서 `dry_run=false` 선택 시 실제 삭제 + 커밋

### 측정 / 집계

- `urls.js`: 측정 대상 URL 중앙 관리. `desktop`/`mobile` × `domestic`/`global` 4 그룹. domestic = 국내 hosting(.kr/.co.kr + themedion.com, bifigen.com), global = 해외 hosting(lactomedi/celladix 의 .com/.sg/.jp/.us)
- `lighthouserc.js`: Desktop LHCI 설정. `LH_SCOPE`(domestic/global) 환경변수로 `urls.desktop[scope]` 선택. throttling 은 로컬 DevTools 와 동일한 `simulate`
- `lighthouserc_mobile.js`: Mobile LHCI 설정. 동일하게 `LH_SCOPE` 로 `urls.mobile[scope]` 선택
- `extract-scores.js`: Desktop/Mobile 결과 파싱 + 요약 생성. `module.exports = { buildAiInput, buildSummary }` 로 재사용 가능
- `regenerate-ai-input.js`: `results/summary.json` 에서 `results/ai-input.json` 만 다시 생성하는 헬퍼 (`slack-test-send.yml` 이 사용)
- `compact-history.js`: `history/` 의 오래된 스냅샷을 ISO 주별 1개씩만 남기고 정리. `DRY_RUN` 환경변수로 dry-run/real-delete 토글. `history-compact.yml` 워크플로가 호출
- `build-3m-table.js`: 현재 vs 과거 비교 표/CSV 생성. `PAST_DAYS`/`OUT_MD`/`OUT_CSV`/`COMPARE_TITLE`/`COMPARE_LABEL` 환경변수로 윈도 변경 가능 (3개월 + WoW 두 번 호출). 표에 per-URL 8주 sparkline trend 컬럼 포함. baseline floor: `2026-04-22`
- `build-regressions.js`: WoW 비교 CSV 에서 perf Δ ≤ -5 인 URL 만 추출해 회귀 보고서 생성 (Job Summary 전용). `REGRESSION_THRESHOLD` 환경변수로 조정 가능

### AI 분석

- `evaluate-applied-actions.js`: `applied-actions.md` 의 적용 액션 효과를 **코드로 검증**. `history/*.json` 의 before `[적용일-7d, 적용일)` / after `[today-7d, today]` 윈도에서 host 의 device별 metric(perf/lcp/cls/tbt) 평균을 비교해 IMPROVED/DEGRADED/NEUTRAL/INSUFFICIENT_DATA 판정. content 키워드로 primary metric 추론(webp→LCP, font→CLS, JS/defer→TBT). 출력 `results/applied-eval.json` + `.md` → AI 에 fact 로 주입 + Job Summary 노출
- `generate-3m-ai-analysis.js`: 3개월 추이 AI 분석
- `generate-ai-suggestions.js`: 이번 실행 결과 기반 AI 제안 (TL;DR + Per-site Diagnosis + Top URL Actions + Cross-cutting 4섹션 구조). 레포 루트 `applied-actions.md` 의 *최근 `APPLIED_WINDOW_WEEKS` 주(기본 12주)* 분량은 **재제안 차단** 용도로 주입. **효과 검증(✅/⚠️/➖)은 더 이상 AI 추론이 아니라 `evaluate-applied-actions.js` 가 코드로 산출한 결과(`applied-eval.json`)를 fact 로 주입** — AI 는 그 결과를 다시 판정하지 않고 host 진단 컨텍스트로만 활용. Slack 에는 Top 6 URL(모바일 3 + 데스크탑 3) 액션, GitHub Job Summary 에는 전 섹션 노출

### Slack 발송 / 삭제

- `build-slack-payload.js`: Slack 메시지 payload 생성. 결과는 `{ main, thread }` 구조 — 메인은 헤더 / WoW 요약 / 대시보드 링크만, 스레드 댓글엔 Top Mobile/Desktop Problems · AI TL;DR · URL별 Best Action · 담당자 멘션을 각각 별도 section block 으로 분할 (Slack "자세히 보기" 토글 회피)
- `send-slack.js`: payload 를 실제 Slack 에 전송. `SLACK_BOT_TOKEN` + `SLACK_CHANNEL_ID` 가 있으면 `chat.postMessage` 로 메인 + 스레드 분리 발송 후 ts 출력(삭제용), 없으면 `SLACK_WEBHOOK_URL` 로 메인만 fallback. `unfurl_links: false, unfurl_media: false` 로 링크 미리보기 비활성화
- `delete-slack-message.js`: `chat.delete` API 로 봇 메시지 삭제. `DELETE_TS` 환경변수에 콤마/공백 구분 다중 ts 지원

### 담당자 매핑 / 적용 액션

- `owners.json`: host → Slack 사용자/그룹 ID 매핑 (`U...` 개인 / `S...` 사용자 그룹). 스레드 댓글의 담당자 멘션에 사용. 매핑 누락 시 `_default` 키로 대체. 멘션 대상은 Slack 에 노출되는 Top 6 URL 의 호스트로 한정
- `applied-actions.md`: 매주 적용한 개선 액션을 한 줄씩 기록. **두 가지 경로**로 갱신됨 — (a) 사용자가 직접 PR/커밋, (b) Slack `/applied-action` 슬래시 커맨드 또는 Message Shortcut → `slack-applied-action/` 서비스 → GitHub Contents API 로 자동 커밋. AI 제안의 신선도 유지 + 효과 검증 유도
- `slack-applied-action/`: Slack `/applied-action` 슬래시 커맨드 + Message Shortcut("Applied Action 기록") 핸들러. **Railway 별도 서비스로 배포**. 상세는 [slack-applied-action/README.md](slack-applied-action/README.md)

### 노션 동기화

- `sync-notion.js`: 매주 Lighthouse 실행 후 `results/compare-wow.csv` 를 노션에 push. **두 DB 분담** — (a) **Master DB** 에 한 row 추가하고 그 row 의 detail page 안에 ⚠️ Regressions 요약 + 📊 Full Table (inline DB, 11 컬럼) 생성 (주차별 archive), (b) `NOTION_CURRENT_DB_ID` 등록 시 **Current DB** 에 (URL, Device) 키로 upsert (항상 최신 79 rows, 사용자 view 영구 유지). Status 는 노션 Formula 로 Perf Δ 기준 🚨 / ✅ / ➖ 자동 분류

### 데이터

- `history/*.json`: 실행별 스냅샷 아카이브 (워크플로가 자동 커밋)

## 실행 방식

### GitHub Actions — 주간 측정

워크플로: `.github/workflows/lighthouse.yml`

- 스케줄 실행: `cron: "7 6 * * 0,3"` (UTC 일·수 06:07)
- 수동 실행: `workflow_dispatch`

**실제 측정은 KST 월·목 00:45 전후에 돕니다.** 예약 시각(06:07 UTC)은 측정 시각이 아니라, 지연을 흡수하기 위해 한참 앞당겨 둔 값입니다.

> **왜 VM 시작보다 9시간이나 앞서 예약하나** — GitHub 예약 워크플로가 이 저장소에서 **4~7시간씩 밀립니다.** 특정 워크플로 문제가 아니라 전체가 같이 밀립니다 (`railway-healthcheck` 예약 00:00 → 실제 03:57~05:26, `history-compact` 예약 01:00 → 실제 05:25~07:19). 분 단위를 옮겨도 소용없었습니다 — 16:00 → 15:53 으로 바꿨지만 11/18 은 22:42, 11/22 는 21:19 에 도착했습니다.
>
> VM 시작 직후로 예약하면 **VM 이 job 을 기다리는** 구조가 되는데, 유예 구간(`GRACE_MINUTES` 4h30m) 안에 job 이 안 오면 VM 이 스스로 꺼져 **회차가 통째로 누락됩니다.** 11/11 · 11/15 · 11/18 · 11/22 가 그렇게 날아갔고, 11/08 이후 3주간 측정이 멈췄습니다.
>
> 예약을 VM 시작보다 한참 앞으로 당기면 **job 이 큐에서 VM 을 기다리는** 구조로 뒤집힙니다. 큐 대기는 무료이고, 러너가 등록되는 즉시 실행됩니다. 관측된 최대 지연 6h49m 를 적용해도 12:56 UTC 도착이라 VM 시작(15:45) 전입니다.
>
> 부수 효과로 **VM 가동도 짧아집니다** — 15:45 시작 → 즉시 측정 → 18:05 종료 → 유휴 30분 → 약 2시간 50분. 기존에는 job 을 기다리느라 5~7시간이었습니다.
>
> 근본 해결은 트리거를 VM 으로 가져오는 것입니다 → [`scripts/setup-dispatch.sh`](scripts/setup-dispatch.sh). 그쪽이 설치되면 큐 대기조차 사라집니다.

Job 구성:

1. `lighthouse` (matrix: `device`(desktop/mobile) × `scope`(domestic/global) = **4 jobs 병렬**) — 각 job 이 `LH_SCOPE` 로 해당 URL 그룹만 측정. scope 별 결과는 manifest 제거 후 device 별 artifact 로 업로드. `matrix.runner` 로 runner 지정 — 나중에 domestic 만 `self-hosted`(Seoul) 로 바꾸면 국내 사이트만 한국 환경 측정
2. `summarize_and_notify` (위 완료 후) — 4 artifact 를 device 별 merge → 요약 / history 커밋 / 3개월 비교 / WoW 비교 / 회귀 보고서 / **적용 액션 효과 검증(evaluate-applied-actions.js)** / AI 분석 + 제안 / Slack 발송 / 노션 sync (secret 등록 시)

### GitHub Actions — 운영 유틸

- `slack-test-send.yml` (`workflow_dispatch`): 마지막 history 스냅샷 → `results/summary.json` 시드 → `regenerate-ai-input.js` → 비교/회귀/AI/페이로드 → Slack 발송. **Lighthouse 측정을 안 거치므로 1~2분 안에 끝남**. 리포트 포맷 검증/리허설용. 노션 sync 는 기본 skip — `sync_notion=true` input 으로 명시적으로 켤 수 있음 (테스트 데이터로 노션 archive 더럽힘 방지)
- `slack-delete.yml` (`workflow_dispatch`): 입력받은 ts 의 봇 메시지를 삭제. 콤마/공백으로 메인 ts + thread ts 등 다중 입력 가능. ts 는 `slack-test-send.yml` 실행 로그의 `main posted (ts=...)` / `thread reply posted (ts=...)` 라인에서 확인
- `railway-healthcheck.yml` (스케줄 + 수동): 매일 1회 Railway `/health` 호출. 실패 시 Slack 으로 "🚨 액션 기록 누락 위험" 알림. Secret `RAILWAY_HEALTH_URL` 필요
- `history-compact.yml` (스케줄 + 수동, **기본 dry-run**): 매주 월요일 `compact-history.js` 실행. dry-run 모드는 어떤 파일이 삭제될지 Job Summary 에만 표시 — 결과 확인 후 수동으로 `dry_run=false` 선택해 실제 삭제 수행

### Railway — `slack-applied-action/` 서비스

`/applied-action` 슬래시 커맨드 + Message Shortcut("Applied Action 기록") 을 처리. 사용자가 Slack 에서 적용한 액션을 입력하면 GitHub Contents API 로 `applied-actions.md` 에 자동 커밋. 다음 주간 실행부터 AI 가 그 액션을 재제안하지 않고 효과 검증으로 전환.

상세 설정 (환경변수, 배포 방법) 은 [slack-applied-action/README.md](slack-applied-action/README.md) 참고.

## 필요한 GitHub Secrets

- `OPENAI_API_KEY`: OpenAI API 호출용
- `SLACK_BOT_TOKEN`: Slack Bot User OAuth Token (`xoxb-...`). 스레드 분리 발송 및 봇 메시지 삭제에 필수. Bot Token Scope 에 `chat:write` 권한 필요
- `SLACK_CHANNEL_ID`: 메시지를 발송할 Slack 채널 ID (`C0XXXXXXXX`). 채널에 봇이 초대돼 있어야 함 (`/invite @앱이름`)
- (선택) `SLACK_WEBHOOK_URL`: `SLACK_BOT_TOKEN` / `SLACK_CHANNEL_ID` 미설정 시의 fallback. 이 모드는 스레드 분리 불가. **`railway-healthcheck.yml` 알림에도 재사용됨**
- (선택) `RAILWAY_HEALTH_URL`: `railway-healthcheck.yml` 이 ping 하는 URL. 예: `https://<service>.up.railway.app/health`. 미설정 시 헬스체크 워크플로가 실패하므로, slack-applied-action 서비스를 운영한다면 등록 권장
- (선택) `NOTION_TOKEN`: Notion Internal Integration Token. `ntn_...` 또는 `secret_...` 둘 다 가능. `sync-notion.js` 가 호출. 미설정이면 노션 sync step 자동 skip
- (선택) `NOTION_WEEKLY_DB_ID` (권장) / `NOTION_PARENT_PAGE_ID` (호환): Master DB ID. 사용자가 만든 DB 를 integration 에 share 한 뒤 DB ID 등록. 매주 워크플로가 이 DB 에 한 row 추가, 그 row 의 detail page 안에 `📊 YYYY-MM-DD Weekly` sub-DB 자동 생성. 두 secret 이름 모두 인식 (`NOTION_WEEKLY_DB_ID` 우선)
- (선택) `NOTION_CURRENT_DB_ID`: Current DB ID. 설정 시 매주 같은 (URL, Device) row 를 upsert — 항상 최신 79 rows 유지. 사용자가 노션에서 정렬/필터/메모 한 번 셋업하면 영구 보존
- `GITHUB_TOKEN`: 기본 제공 토큰 사용, 별도 설정 불필요 (history 자동 커밋용)

### Railway (`slack-applied-action`) 서비스 환경변수

`slack-applied-action/` 디렉터리 Root 로 배포한 서비스에 등록.

- `SLACK_SIGNING_SECRET`: Slack App **Basic Information → Signing Secret** (요청 서명 검증)
- `SLACK_BOT_TOKEN`: 위와 동일 (스레드에 결과 게시 + Modal 열기)
- `GITHUB_TOKEN`: Fine-grained PAT (Contents: Read & Write 만, 본 레포 한정 권장)
- (선택) `GITHUB_REPO` / `GITHUB_FILE_PATH` / `GITHUB_BRANCH` / `COMMIT_AUTHOR_NAME` / `COMMIT_AUTHOR_EMAIL`: 기본값 사용 시 생략

### Notion 셋업 (선택)

매주 노션 Master DB 에 한 주차 row 가 자동 추가되도록:

1. **Integration 생성**: https://www.notion.so/profile/integrations → "+ New integration" (Internal) → Save → **Internal Integration Secret** 복사 (`ntn_...` 또는 `secret_...`)
2. **Master DB 생성**: 노션에 새 데이터베이스 (full page 또는 inline) — 이름 예: `Weekly Snapshots`. 다음 컬럼 셋업:

   | 컬럼 | Type | 비고 |
   |---|---|---|
   | (Title — 임의 이름) | Title | 코드가 자동 감지 |
   | Date | Date | |
   | Regressions | Number | |
   | Improvements | Number | |
   | Total URLs | Number | |
   | Past Snapshot | Text (rich_text) | |

   (Title 외 컬럼은 누락돼 있어도 skip + warning 으로 처리됨)

3. **Integration 권한**: DB 우상단 `···` → **Connections** → 위 integration 추가
4. **DB ID 복사**: DB URL 의 32자 hex (dash 포함 형식도 OK)
5. **GitHub Secrets 등록**:
   - `NOTION_TOKEN` = 1단계의 token
   - `NOTION_WEEKLY_DB_ID` = 4단계의 DB ID (또는 기존 `NOTION_PARENT_PAGE_ID` 의 값으로 등록해도 OK — fallback 지원)

이후 매주 lighthouse 실행 시 Master DB 에 한 row 추가:

```
Master DB: Weekly Snapshots
┌───────────────────────────────────────────────────────────┐
│ Title           │ Date  │ Reg │ Imp │ Total │ Past Snap  │
├───────────────────────────────────────────────────────────┤
│ 📊 2026-05-26 W │ 5/26  │  1  │ 11  │  79   │ 2026-05-19 │ ← click
│ 📊 2026-05-19 W │ 5/19  │  3  │  2  │  79   │ 2026-05-12 │
└───────────────────────────────────────────────────────────┘
                            ↓
              row detail page:
              ├ ⚠️ Regressions (perf Δ ≤ -5) bulleted list
              ├ ℹ️ 회귀/개선/총 URL 카운트 callout
              └ 📊 Full Table (inline DB, 11 컬럼)
                  URL · Device · Host · Path · Trend(8w)
                  Perf Now/Δ · LCP Now/Δ · CLS Now
                  Status (Formula 자동: 🚨 회귀 / ✅ 개선 / ➖ 유지)
```

> ⚠️ 매주 새 inline DB 가 생성되므로, 노션에서 컬럼 type 을 수동 수정해도 다음 주 새 DB 에는 적용 안 됨. schema 변경이 필요하면 [sync-notion.js](sync-notion.js) 의 `createInlineDatabase()` 를 수정.

#### (선택) Current DB — 최신 상태만 upsert

Master DB 의 inline DB 는 매주 새로 만들어지므로 사용자 정렬/필터/메모가 보존되지 않습니다.
별도로 *항상 최신 79 rows 만* 유지하는 Current DB 를 두면 한 번 셋업한 view 가 영구 유지됩니다.

1. **새 DB 생성** — 이름 예: `Latest URLs Snapshot`
2. **컬럼 셋업** — Master 의 inline DB 와 같은 schema:

   | 컬럼 | Type | 비고 |
   |---|---|---|
   | URL | Title | (자동 감지) |
   | Device | Select | mobile / desktop |
   | Host | Select | |
   | Status | Formula | `if(prop("Perf Δ") <= -5, "🚨 회귀", if(prop("Perf Δ") >= 5, "✅ 개선", "➖ 유지"))` |
   | Perf Now / Perf Δ / LCP Now / LCP Δ / CLS Now | Number | |
   | Trend (8w) / Path | Text (rich_text) | |

3. **Integration 권한** 추가
4. **GitHub Secret** `NOTION_CURRENT_DB_ID` = 새 DB ID 등록

이후 매주 워크플로가:
- Master DB 에 row 추가 (archive)
- Current DB 의 (URL, Device) row 를 query → 있으면 update, 없으면 create

→ 한 번 노션에서 정렬/필터/Group by Host 같은 view 셋업하면 매주 그대로 유지됨. 사용자가 row 옆에 단 메모/커스텀 컬럼도 보존됨.

(옵션) `NOTION_ARCHIVE_STALE=true` env 면 새 CSV 에 없는 기존 Current DB row 를 자동 archive. 기본은 안전하게 유지.

### Slack App 설정 요약

- **Bot Token Scopes**: `chat:write`, `commands`
- **Slash Commands**: `/applied-action` → Request URL: Railway 서비스의 `POST /applied-action`
- **Interactivity & Shortcuts**:
  - Interactivity Request URL: Railway 서비스의 `POST /slack/interactivity`
  - Message Shortcut: Name "Applied Action 기록", Callback ID `record_applied_action` — 메시지 ⋯ 메뉴에서 실행. 스레드 안에서도 가능 (슬래시 커맨드는 Slack 정책상 스레드 불가 → Shortcut 필수)

## 주요 산출물

실행 중/후 생성되는 파일:

- `results/summary.json`: 통합 요약 원본
- `results/summary.md`: 요약 Markdown
- `results/compare-3m-all.md` / `.csv`: 3개월 비교 (sparkline trend 포함)
- `results/compare-wow.md` / `.csv`: 주간(WoW) 비교
- `results/regressions-wow.md`: WoW 회귀 보고서 (perf Δ ≤ -5 만 — Job Summary 전용)
- `results/compare-3m-ai.md`: 3개월 AI 인사이트
- `results/ai-input.json`: AI 입력 데이터
- `results/ai-suggestions.md`: AI 제안 결과 (TL;DR / Per-site / Top URL Actions / Cross-cutting)
- `results/applied-eval.json` / `.md`: 적용 액션 효과 검증 결과 (코드 산출, Job Summary 노출)
- `results/slack-payload.json`: Slack 전송 payload (`{ main, thread }` 구조)

그리고 워크플로에서 `history/<timestamp>.json`으로 스냅샷을 커밋/푸시합니다.

## 측정 설정 포인트

### Desktop (`lighthouserc.js`)

- `numberOfRuns: 5`
- `formFactor: "desktop"`
- `screenEmulation` 1350×940, DPR 1 (로컬 DevTools desktop preset 과 동일)
- `throttlingMethod: "simulate"` (로컬 Chrome DevTools 기본값과 일치 — `devtools` 와 달리 runner 의 네트워크 throttle 을 모델값 `rttMs:40` 으로 대체)
- `throttling`: rttMs 40 / throughputKbps 10240 / cpuSlowdownMultiplier 1
- `maxWaitForLoad: 90000`

### Mobile (`lighthouserc_mobile.js`)

- `numberOfRuns: 5`
- `formFactor: "mobile"`
- `screenEmulation` 활성화 (390×844, DPR 2 — iPhone 계열에 가깝게)
- `throttlingMethod: "simulate"`
- `throttling`: rttMs 150 / throughputKbps 5000 (국내 LTE/5G 체감에 근접 — simulate 용 key 로 정정)
- `cpuSlowdownMultiplier: 1` (CPU throttle 없음 — 상위 단말 기준)
- `maxWaitForLoad: 90000`

> 주의 1: Lighthouse 공식 Mobile 프리셋(CPU 4x, Slow 4G)보다 느슨하므로, 본 측정 점수는 PageSpeed Insights/Chrome DevTools 기본 Mobile 결과보다 높게 나옵니다. 실제 자사 이용자(국내 LTE/5G·상위 iPhone) 환경에 맞춘 의도적인 설정입니다.
>
> 주의 2: `simulate` 는 네트워크 throttle 을 모델값으로 대체하지만, **측정 지점에서 서버까지의 실제 RTT 는 못 줄입니다.** origin 별 서버 응답 시간이 실측값으로 시뮬레이션에 반영되고, 그 값이 요청 체인마다 다시 부과되기 때문입니다. 그래서 **측정 위치가 사이트 서버와 가까울수록 빠르게 측정됩니다.**

### 측정 위치 (2026-09-08 전환)

`domestic` 은 **춘천 self-hosted runner**(라벨 `chuncheon`, OCI `ap-chuncheon-1`), `global` 은 **GitHub 호스티드 runner** 에서 측정합니다. 목적은 "점수를 잘 받는 것"이 아니라 **각 사이트를 실사용자와 가까운 곳에서 재는 것** 입니다 — 국내몰 서버는 한국, 해외몰(Shopify) 원본은 미국에 있습니다.

전환 전에는 국내몰도 GitHub runner(US)에서 측정해 태평양 왕복 지연이 LCP 에 누적됐습니다. 같은 URL·같은 시각·같은 설정으로 양쪽 러너를 비교한 결과(`curicell.kr` 상품 상세):

| | 춘천 | GitHub(US) |
|---|---:|---:|
| desktop perf / LCP | 42 / 4,384ms | 34 / 6,246ms |
| mobile perf / LCP | 45 / **9,878ms** | 36 / **25,592ms** |

> 주의 3: **CLS 는 전환으로 한 방향으로 움직이지 않습니다.** 위 `curicell.kr` 단일 비교에서는 올랐지만(desktop 0.272 → 0.358), 국내 17개 URL 을 전환 전 6회차(08-19~09-06)와 전환 후 6회차(09-09~09-27) 평균으로 비교하면 URL 마다 방향이 갈립니다 — desktop 은 URL별 변화 중앙값 +0.033(대부분 소폭 상승, `housweet` 2개 URL 만 −0.33~−0.36 급락), mobile 은 중앙값 −0.027 입니다. "빨리 로드되면 가려져 있던 시프트가 드러나 CLS 가 오른다" 는 설명은 일부 URL 에만 맞으므로, **전환 전후 CLS 차이를 측정 위치 효과로 일반화해 해석하지 마세요.**
>
> 주의 4: 춘천 러너는 1대이므로 **domestic desktop/mobile 이 순차 실행**됩니다. 전체 소요 시간은 늘지만, 같은 머신에서 Chrome 두 세션이 동시에 돌면 CPU 경합으로 TBT/SI 가 오염되므로 의도된 구성입니다. `global` 2 jobs 는 GitHub runner 에서 병렬로 돕니다.
>
> 주의 5: 전환으로 국내 URL 지표가 크게 이동하므로 **전환 전 스냅샷과 비교하면 안 됩니다.** `EARLIEST_BASELINE_DATE` 를 `2026-09-08` 로 올려 비교 윈도에서 배제했습니다 — `evaluate-applied-actions.js` 와 `build-3m-table.js` **두 파일 모두** 에 있으니 함께 유지하세요.

러너 구축·자동 종료 스크립트는 [`scripts/`](scripts/) 참고.

### 측정 환경 기록 (`summary.json` → `environment`)

`cpuSlowdownMultiplier: 1` 이라 **러너의 CPU 성능이 TBT/SI 에 직접 반영**되고, Chrome 버전이 오르면 지표가 이동합니다. 점수 변화가 사이트 변경 때문인지 환경 변경 때문인지 사후에 구분하려면 기록이 필요하므로, 회차마다 `device × scope` 로 남깁니다.

```
environment.desktop.domestic = { benchmarkIndex, benchmarkIndexMin, benchmarkIndexMax,
                                 chrome[], lighthouse[], sampleCount }
environment.desktop.global   = { ... }
environment.mobile.domestic  = { ... }
environment.mobile.global    = { ... }
```

**`scope` 로도 쪼개는 이유** — 전환 이후 `domestic` 은 춘천, `global` 은 GitHub 러너라 **서로 다른 머신**입니다. `device` 로만 묶으면 두 러너의 `benchmarkIndex` 가 한 평균에 섞여 어느 쪽 CPU 문제인지 구분할 수 없습니다. scope 는 `urls.js` 를 단일 출처로 URL 을 대조해 판별합니다.

**읽는 법**

- `benchmarkIndexMax - Min` 이 크면 그 회차에 **CPU 경합**이 있었다는 신호입니다. 그 회차의 TBT·SI 는 신뢰도가 낮습니다.
- `benchmarkIndex` 자체가 이전 회차 대비 크게 떨어졌다면 러너 머신 사정이 바뀐 것이므로, 점수 하락을 사이트 문제로 해석하면 안 됩니다.
- 참고 기준값: 춘천 러너 desktop 약 3,000 / GitHub 호스티드 러너 desktop 약 2,460.

> 실제 사례 — 2026-09-13 회차에서 `lactomedi.sg` 데스크톱 점수가 68 → 56 으로 떨어졌는데, LCP 는 3,718 → 3,368ms 로 오히려 개선됐고 TBT 만 96 → 242ms 로 튀었습니다. 사이트가 아니라 **GitHub 러너의 CPU 변동**이 원인입니다. 해외 URL 의 회차 간 점수 변동폭은 `lactomedi.sg` 기준 ±20 점이라, 5~6 점 하락은 노이즈 범위입니다.

## 집계/판정 로직

`extract-scores.js`에서:

- Lighthouse 결과(JSON/manifest)를 파싱
- URL+디바이스 단위로 **trimmed mean**(상하 1개 제외 평균, 4 run 이상일 때) 집계 → runner 노이즈/outlier 완화
- 임계값(아래)으로 상태 판정
- 문제 URL 목록 및 invalid 보고서 생성

### 임계값 (Performance score, 100점 만점)

- `WARN`: 80 미만 (`warn: 0.8`)
- `CRIT`: 60 미만 (`crit: 0.6`)
- `OK`: 80 이상

Slack 알림은 전체 `overall.status !== "OK"`일 때만 전송됩니다.

## 로컬 실행(선택)

Node.js 18+ 기준:

```bash
npm install -g @lhci/cli
lhci autorun --config=lighthouserc.js
lhci autorun --config=lighthouserc_mobile.js
node extract-scores.js
node build-3m-table.js
# WoW 비교 (별도 환경변수)
PAST_DAYS=7 OUT_MD=results/compare-wow.md OUT_CSV=results/compare-wow.csv \
  COMPARE_TITLE="Week-over-Week Comparison" COMPARE_LABEL="Past (~7d ago)" \
  node build-3m-table.js
node build-regressions.js
node generate-3m-ai-analysis.js
node generate-ai-suggestions.js
node build-slack-payload.js
node send-slack.js     # 실제 발송 (SLACK_BOT_TOKEN/CHANNEL_ID 필요)
```

`generate-*` 스크립트는 `OPENAI_API_KEY` 환경변수가 필요합니다.

### Slack 메시지 포맷만 검증 (Lighthouse 스킵)

리포트 포맷 변경을 검증하고 싶을 때는 GitHub UI 에서 **Actions → Slack Test Send (skip measurements) → Run workflow** 실행 (1~2분 소요). 발송 결과의 ts 가 로그에 출력되므로, 잘못 보낸 경우 **Slack Delete Message** 워크플로에 그 ts 를 입력해 삭제할 수 있습니다.

## 트러블슈팅

### 1) `NO_FCP` 오류 (페이지가 paint되지 않음)

특정 URL에서 간헐적으로 발생할 수 있습니다.

- 원인 예시: 봇 차단, 지역/네트워크 이슈, 렌더링 타임아웃, 일시적 서버 응답 문제
- 대응:
  - 문제 URL 단독 재실행으로 재현 확인
  - `numberOfRuns` 조정(예: 5 -> 3)
  - `maxWaitForLoad` 상향
  - 문제 URL을 별도 잡으로 분리해 전체 실패 전파 방지

### 2) 3개월 비교 표에서 현재값(`Now`) 빈값

- `results/summary.json`의 `items`가 비어 있거나 누락되면 발생
- `extract-scores.js` 실행 결과의 `items` 필드 존재 여부 확인

### 3) URL 오타/리다이렉트

- URL 오타는 측정 실패/왜곡의 주요 원인입니다.
- 리다이렉트(예: 모바일 UA 로 `cleanery.co.kr` 요청 → `m.cleanery.co.kr` 301)가 있어도, `extract-scores.js` 는 측정에 사용한 **요청 URL(`requestedUrl`)** 을 기준으로 키를 잡아 device(desktop/mobile) 와 일치시킵니다. 과거에는 개별 LHR 파싱 경로가 `finalUrl`(리다이렉트 후 URL)을 써서 데스크탑으로 측정한 URL 이 `m.*` 로 잡혀 모바일처럼 보이는 오판정이 있었으나 수정됨.
- **리다이렉트 자체는 측정값을 부풀립니다.** `requestedUrl` 정규화는 집계 키를 바로잡을 뿐, 리다이렉트 왕복(DNS+TCP+TLS+3xx)은 그대로 LCP 에 얹힙니다. 따라서 측정 대상은 **최종 도달 URL 로 직접 지정**해야 합니다.
- 실제 사례 — `m.curicell.kr` 은 본 도메인으로 넘기는 302 만 남은 상태여서, mobile curicell 3개 URL 이 실제 페이지 대신 리다이렉트를 측정하고 있었습니다. `m.` 을 제거해 `curicell.kr` 로 직접 측정하도록 정정했습니다. 반대로 `m.cleanery.co.kr` 은 별도 모바일 사이트가 살아 있어(200) 그대로 유지합니다.
- 새 URL 추가 시에는 `urls.js` 의 항목이 실제 최종 도달 도메인과 device 의도에 맞는지 확인하세요. 확인 방법:

```bash
UA='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
curl -s -o /dev/null -A "$UA" -w '%{http_code} -> %{redirect_url}\n' "<확인할 URL>"
```

## 운영 팁

- URL 수가 많아 실행 시간이 길다면:
  - 사이트군별로 워크플로 분리
  - run 수를 URL 중요도별로 차등
- Slack 알림 노이즈가 많으면:
  - `warn`/`crit` 임계값 재조정
  - invalid 보고서와 분리 알림
- **적용한 액션을 빠짐없이 기록**해야 AI 제안 품질이 유지됩니다.
  - 권장: 주간 리포트 스레드의 각 URL 블록 옆 **"✅ 액션 기록" 버튼** (host 자동 입력)
  - 대안: 메시지 ⋯ 메뉴 → **"Applied Action 기록"** Shortcut (스레드 안에서도 가능)
  - 메인 채널에서는 `/applied-action <host> <내용>` 슬래시 커맨드도 사용 가능
  - modal 의 "적용 내용" 은 **여러 줄 입력 가능** — 줄당 1 entry 로 자동 분할, 들여쓰기로 시작한 줄은 이전 entry 의 부연으로 합쳐짐
  - 모든 경로가 `applied-actions.md` 에 자동 커밋 → 다음 주간 실행부터 같은 액션 재제안 차단 + 효과 검증으로 전환
- 담당자가 바뀌면 `owners.json` 의 host → Slack ID 매핑을 업데이트하세요. `_default` 가 fallback 입니다.

