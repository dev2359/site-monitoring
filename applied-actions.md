# Applied Actions

매주 적용한 개선 액션을 이 파일에 한 줄씩 기록하세요. CI 의 `generate-ai-suggestions.js`
가 이 파일을 읽어 AI 프롬프트에 주입하므로, 이미 적용한 액션이 매주 같은 조언으로
반복되는 것을 막고, 다음 측정에서 효과 검증 코멘트가 나오도록 유도합니다.

## 작성 형식

```
- [YYYY-MM-DD] host 적용 내용 한 줄 (어떤 metric 을 노린 변경인지 포함)
```

예시:
```
- [2026-05-18] wellit.co.kr hero 배너 WebP 변환 + fetchpriority="high" 적용 (LCP 단축 목적)
- [2026-05-18] celladix.co.kr GA/Meta Pixel 스크립트 defer 적용 (TBT 단축 목적)
- [2026-05-25] themedion.com 폰트 5종 → 2종 축소 + woff2 preload 추가 (FCP/LCP 동시 개선 목적)
```

## Slack 에서 자동 기록 (권장)

직접 편집하는 대신 Slack 리포트 스레드의 각 URL 블록 옆 **"✅ 액션 기록" 버튼**을 누르면
host 가 자동 입력된 modal 이 열립니다. 내용만 적어 제출하면 이 파일에 한 줄씩 자동 커밋됩니다.

modal 의 "적용 내용" textarea 는 **여러 줄 입력 가능** — 한 번에 여러 액션을 기록하면 줄 단위로
분할되어 각각 별도 entry 로 저장됩니다. 한 액션의 부연 설명은 줄 앞에 공백/탭으로 들여쓰기하면
이전 entry 에 이어 붙어 한 줄로 유지됩니다.

예시 입력:
```
hero 배너 WebP 변환 (LCP)
  → 2.4MB → 380KB, eager loading 추가
vendor.js 코드 스플리팅 + defer (TBT)
```
→ 2 개 entry 로 저장:
```
- [YYYY-MM-DD] wellit.co.kr hero 배너 WebP 변환 (LCP) → 2.4MB → 380KB, eager loading 추가
- [YYYY-MM-DD] wellit.co.kr vendor.js 코드 스플리팅 + defer (TBT)
```

## 액션 기록 (여기 아래에 누적)

<!-- 여기 아래부터 매주 한 줄씩 추가 -->
- [2026-05-19] wellit.co.kr 테스트 - 채널 모드 동작
- [2026-05-21] wellit.co.kr 테스트 적용
- [2026-05-26] wellit.co.kr 메인 페이지, 상품 분류 페이지, 브랜드 소개 등 png나 jpg파일 등 일부 페이지 wepbp 파일 변환
- [2026-05-26] curicell.kr promotion.js 파일 내부 불필요한 코드 제거 or 주석 처리(추후 사용할 수 있거나 히스토리가 명확하지 않은 코드는 주석)
- [2026-05-26] curicell.kr 썸네일 제외 보이는 이미지들 webp로 변경
- [2026-05-26] curicell.kr 중복으로 불러오는 font 수정 (2359.css의 @import로 구글 폰트 불러오는 부분 주석처리 -> layout에서 cdn 형식으로 불러오고 있어 중복으로 호출하고 있었음)
- [2026-05-31] housweet.kr 상품 상세 페이지 썸네일 lazy load 제거 (LCP 개선 위함)
- [2026-06-12] curicell.kr promotion.js 파일 사용하지 않는(않을) 주석 제거
- [2026-06-12] housweet.kr 71번 상품 옵션 선택 관련 js 수정
- [2026-06-17] celladix.co.kr 대표이미지 lazy 제거 + fetchpriority 적용 (LCP)
- [2026-06-17] celladix.co.kr 본문용 lazy 셀렉터 #prdDetail .cont img로 정정 (LCP 회귀 방지)
- [2026-06-17] celladix.co.kr setInterval을 observer/이벤트로 전환 (TBT)
- [2026-06-28] celladix.co.kr 1. 픽셀 스크립트 통합 및 중복 제거 (TBT)
- [2026-06-28] celladix.co.kr 인라인 <script> 4개 → 1개 IIFE로 통합, 공통 유틸 pixel-utils.js 분리
- [2026-06-28] celladix.co.kr 2. 장바구니·네이버페이 중복 로직 제거 (TBT)
- [2026-06-28] celladix.co.kr collectProductItems() 공통 함수화로 중복 코드 제거
- [2026-06-28] celladix.co.kr 3. 상품 변수 감지 폴링 단축 (TTI)
- [2026-06-28] celladix.co.kr setInterval 500ms → 200ms 단축
- [2026-06-28] celladix.co.kr 4. 이벤트 바인딩 네임스페이스 적용 (TBT)
- [2026-06-28] celladix.co.kr .click() → .on('click.pixelCart') 중복 바인딩 방지
- [2026-06-28] celladix.co.kr 5. 첫 슬라이드 이미지 우선 로드 (LCP)
- [2026-06-28] celladix.co.kr fetchpriority: high 설정, loading 속성 제거
- [2026-07-06] housweet.kr 상세페이지 프로모션 세팅 이미지들 jpg -> webp로 변경하였으나 셀프로 lighthouse로 성능 확인하였을 때 성능이 오히려 저하되었음.... 다시 다른 액션 취할 예정
- [2026-07-10] celladix.co.kr 불필요한 DOM 리플로우/리페인트 제거 (TBT)
- [2026-07-10] celladix.co.kr 레이아웃 안정화 위한 CSS(min-height 셋팅) 예약영역 확보 (CLS)
- [2026-07-14] celladix.co.kr 상세페이지 webp 배너 크기 변경 (LCP)
- [2026-08-18] celladix.co.kr JS 폴링(setInterval) → MutationObserver/이벤트 기반 전환 (TBT)
- [2026-08-18] celladix.co.kr 썸네일 alt observer 감시 범위 축소 (TBT)
- [2026-08-18] celladix.co.kr 장바구니 버튼 바인딩 observer 9개 → 1개 통합 (TBT)
- [2026-08-18] celladix.co.kr JS 인라인 스크립트 위치 이동 (렌더링 블로킹 → FCP)
- [2026-08-18] celladix.co.kr MutationObserver 3개 → 1개 통합 (TBT)
- [2026-08-18] celladix.co.kr CSS 셀렉터 중괄호 누락 수정 (스타일 깨짐)
- [2026-08-18] celladix.co.kr .view_cnt 애니메이션 top→transform 전환 (리플로우/메인스레드)
- [2026-08-18] celladix.co.kr transition: all → 특정 속성 지정 (렌더링 비용, .title i / .deal100 button)
- [2026-08-18] celladix.co.kr 중복 CSS 규칙 정리 — .npay_btn_link.npay_btn_pay, .fixed_timer.mo_only (파일 용량)
- [2026-08-18] celladix.co.kr vsc-controller 규칙 3중 → 1개 병합 (파일 용량)
- [2026-08-18] celladix.co.kr console.log / 디버그 주석 제거 (파일 용량)
- [2026-08-18] celladix.co.kr 상세페이지 배너 WebP 변환 (LCP)
- [2026-08-20] curicell.kr 상단 header에 불필요해 숨김처리 된 .xans-layout-shoppinginfo 요소 제거(주석처리)
- [2026-08-24] cleanery.co.kr 상품 썸네일 width/height 명시 -> aspect-ratio: 1/1;  (CLS)
- [2026-08-24] cleanery.co.kr main_vis setTimeout 제거 + 조건부 초기화 (CLS)
- [2026-08-24] cleanery.co.kr 갤러리 Swiper 조건부 초기화 (TBT)
- [2026-08-24] cleanery.co.kr 카카오 트래킹 setInterval 무한폴링 수정 (TBT)
- [2026-08-24] cleanery.co.kr snap_combine_script async/defer 중복 속성 제거 (TBT)
- [2026-08-24] cleanery.co.kr txt_rv min-height 고정 (CLS)
- [2026-08-24] cleanery.co.kr txt_review.js 셀렉터 오류 수정 (안정성)
- [2026-08-24] cleanery.co.kr lozad.js head 하단 이동 + defer (LCP)
- [2026-10-22] housweet.kr 상품 썸네일 aspect-ratio 적용
- [2026-11-02] lactomedi.com 불필요하게 큰 이미지들을 불러오는 곳 크기 조정
- [2026-12-21] celladix.co.kr 뱃지 이미지 aspect-ratio 지정 (CLS)
- [2026-12-22] curicell.kr d_review_240325.png 이미지 크기 지정
- [2026-12-22] celladix.co.kr, bifigen.com 프로모션 용 썸네일 Webp로 게시 (LCP)
