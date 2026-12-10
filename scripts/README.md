# scripts

국내(춘천) 측정 러너 구축 스크립트. 측정 대상 사이트가 국내 호스팅인데 GitHub 호스티드
러너(US/EU)에서 측정해 태평양 왕복 지연이 LCP 에 누적되던 문제를 해소하기 위한 것.
배경은 루트 [README.md](../README.md) 의 "측정 환경" 절 참고.

## 실행 순서

새 인스턴스에서 세 번 실행한다.

```bash
# 1) 러너 설치 — Chrome, Node, actions-runner 등록, systemd 서비스, 스모크 테스트
export RUNNER_TOKEN=<Settings→Actions→Runners→New self-hosted runner 의 토큰>
sudo -E bash scripts/setup-runner.sh

# 2) 자동 종료 설치 — 비용 절감의 핵심
sudo bash scripts/setup-auto-shutdown.sh

# 3) 측정 트리거 설치 — 회차 누락 방지의 핵심
export GH_TOKEN=<Fine-grained PAT, Actions = Read and write>
sudo -E bash scripts/setup-dispatch.sh
```

`RUNNER_TOKEN` 은 **발급 후 1시간 만료**라 실행 직전에 받는다.

## setup-dispatch.sh

**GitHub 예약 워크플로(schedule)를 쓰지 않고 VM 이 직접 측정을 트리거한다.**

이 저장소에서 예약 실행이 **4~7시간씩 밀린다.** 특정 워크플로의 문제가 아니라 전체가 같이 밀린다 — `railway-healthcheck`(예약 00:00)는 03:57~05:26 에, `history-compact`(예약 01:00)는 05:25~07:19 에 돌았다. GitHub 의 예약 실행은 보장된 스케줄이 아니라 best-effort 큐이기 때문이다.

그래서 두 가지가 깨진다.

1. VM 이 15:45 UTC 에 깨어 유예 구간(`GRACE_MINUTES`) 안에 job 이 안 오면 **스스로 꺼져 회차가 통째로 누락된다.** 10/28 · 11/04 · 11/11 · 11/15 가 그렇게 날아갔다.
2. 누락되지 않아도 **VM 이 4~7시간을 대기로 날린다.** 실제 측정은 2시간 16분인데 가동은 7시간이었다.

OCI 스케줄러가 깨운 직후 VM 이 `workflow_dispatch` 를 호출하면 러너가 이미 켜져 있으므로 지연이 사실상 0 이 되고, 가동 시간이 **측정 시간 + 유휴 30분**으로 수렴한다.

| | |
|---|---|
| 트리거 | 부팅 후 3분 (systemd 타이머) |
| 인증 | Fine-grained PAT — `Actions = Read and write`, 이 저장소만 |
| 설정 파일 | `/etc/lh-dispatch.env` (600, root) |

### 가드 3겹

VM 은 측정 외의 이유로도 부팅된다(수동 시작, 재부팅). 그때 측정이 멋대로 돌지 않도록 막는다.

1. **요일** — UTC 일·수(= KST 월·목)가 아니면 건너뜀
2. **시간 창** — UTC 15~17 시가 아니면 건너뜀 (OCI 가 15:45 에 깨움)
3. **중복** — 최근 6시간 내 실행이 있으면 건너뜀

3번 조회가 실패하면 **가드를 생략하고 트리거한다.** 중복 실행보다 회차 누락이 더 비싸기 때문이다.

### 설치 후

트리거가 한 회차 정상 동작한 것을 확인한 뒤 `lighthouse.yml` 의 `schedule` 블록을 제거한다. 둘을 같이 두면 지연된 예약 실행이 중복 회차를 만들거나, `concurrency: cancel-in-progress: true` 때문에 진행 중인 측정을 취소시킬 수 있다.

**PAT 가 만료되면 트리거가 조용히 멈춘다** (`journalctl -t lh-dispatch` 에 HTTP 401 로 남음). 만료일을 기록해 둘 것. 갱신은 `/etc/lh-dispatch.env` 의 `GH_TOKEN` 만 교체하면 즉시 적용된다.

## 대상 환경

| | |
|---|---|
| 리전 | OCI `ap-chuncheon-1` (또는 `ap-seoul-1`) |
| Shape | `VM.Standard.E5.Flex` 2 OCPU (4 vCPU) / 8GB |
| OS | Ubuntu 24.04 **x86_64** |
| 러너 라벨 | `chuncheon` |

**x86_64 전용**이다. arm64 에는 `google-chrome-stable` 정식 빌드가 없어 Chromium 으로
대체해야 하고, 그러면 측정 도구가 실사용자 브라우저와 달라진다. 스크립트가 아키텍처를
검사하고 arm64 면 중단한다.

## setup-runner.sh

- **`libicu-dev`** — actions-runner 가 .NET 런타임이라 없으면 `config.sh` 가 즉시 죽는다.
  에러 메시지가 불친절해서 처음 겪으면 원인 찾기 어려운 지점.
- **Google Chrome** — GitHub 호스티드 러너에는 프리인스톨돼 있지만 새 VM 에는 없다.
  빠지면 `lhci autorun` 이 Chrome 을 못 찾고 실패한다. 경로를 러너 `.env` 의 `CHROME_PATH` 에 기록.
- **non-root 유저(`ghrunner`)** — root 로 Chrome 을 띄우면 sandbox 가 꺼져 GitHub 호스티드
  러너와 실행 조건이 달라진다. 측정 환경을 맞추기 위한 것.
- **locale 미변경** — Chrome 의 `Accept-Language` 가 바뀌면 계속 GitHub 러너(en-US)에서
  측정하는 해외 사이트와 조건이 달라져 비교 축이 하나 더 생긴다.
- 마지막에 스모크 테스트로 `benchmarkIndex` 를 출력한다. **이 값을 기록해 둘 것** —
  이후 `summary.json` 의 `environment.<device>.benchmarkIndex` 가 여기서 크게 벗어나면
  CPU 경합 신호다.

## setup-auto-shutdown.sh

측정은 주 2회 × 2~3시간(월 약 24시간)뿐이라 상시 가동은 낭비다. 종료를 **VM 스스로**
수행하게 해서, GitHub 쪽 실패로 인한 요금 누수 가능성을 없앤다.

| 장치 | 동작 |
|---|---|
| 유휴 종료 | **기본 꺼짐** (`IDLE_SHUTDOWN=1` 로 켬). 켜면 `Runner.Worker` 가 연속 30분 없을 때 종료 (5분마다 점검) |
| 유예 구간 | 유휴 종료를 켰을 때만 해당. 부팅 후 270분은 판정 보류 |
| 절대 상한 | 부팅 후 540분이면 무조건 종료 |

**유휴 종료를 기본으로 끈 이유 (2026-12)**: GitHub 예약 실행이 5시간 넘게 늦은 회차마다 VM 이
유휴 판정으로 먼저 꺼져 2026-10-07~11-22 사이 8회가 통째로 누락됐다. 지금은 종료를 관리자
스케줄(KST 월·목 10:00)에 맡기고, 이 스크립트는 절대 상한만 백스톱으로 건다. 외부 종료
스케줄이 없는 환경에서만 `IDLE_SHUTDOWN=1` 로 켤 것.

**자동 업데이트와의 충돌**: 부팅 30분쯤 뒤 `unattended-upgrades` 가 밀린 업데이트를 설치하면
`needrestart` 가 러너를 재시작해 실행 중인 측정을 죽인다 (2026-11-29, 12-06 회차).
`setup-runner.sh` 가 `/etc/needrestart/conf.d/lh-runner.conf` 로 러너를 재시작 대상에서 뺀다.

**유예 구간이 왜 필요한가**: GitHub 의 예약 워크플로는 정시에 뜨지 않고 수 분~수십 분 밀린다.
00:45 에 켰는데 워크플로가 01:20 에 뜨면 유예 없이는 01:15 에 스스로 꺼져 그 회차를 날린다.

### 시작 트리거는 별도

이 스크립트는 **종료만** 담당한다. 스케줄(월·목 01:00 KST) 15분 전에 인스턴스를 켜주는
장치가 따로 필요하다.

1. **OCI Resource Scheduler** — 콘솔에서 크론만 지정. 추가 개발 없음. 가장 단순.
2. **상시 가동 서버의 cron + OCI CLI** — 측정에 관여하지 않으므로 공유 서버 문제와 무관.
3. GitHub Actions 선행 job — OCI 자격증명을 secrets 에 넣어야 해서 비권장.

GitHub 은 조건에 맞는 러너가 나타날 때까지 job 을 큐에 보관하므로, 켜두기만 하면 워크플로
쪽에 대기 로직은 필요하지 않다.

## 러너 등록 후

1. Settings → Actions → Runners 에서 러너가 `Idle` 인지 확인
2. [lighthouse-config-test.yml](../.github/workflows/lighthouse-config-test.yml) 을
   `runner=chuncheon` 으로 수동 실행 → `ubuntu-latest` 결과와 비교
3. 기대대로면 [lighthouse.yml](../.github/workflows/lighthouse.yml) matrix 의 domestic 2줄을
   `chuncheon` 으로 전환
4. **기준선 단절 처리** — 전환 시점 이전 데이터가 비교에 섞이지 않도록
   `EARLIEST_BASELINE_DATE` 를 전환일로 올린다.
   [evaluate-applied-actions.js](../evaluate-applied-actions.js) 와
   [build-3m-table.js](../build-3m-table.js) **두 파일 모두** 수정해야 한다.

## 점검 명령

```bash
systemctl list-timers 'lh-*'        # 타이머 상태
journalctl -t lh-idle -n 30         # 유휴 판정 로그
sudo /opt/actions-runner/svc.sh status
```
