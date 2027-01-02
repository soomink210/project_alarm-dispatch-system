# 알림 발송 시스템

- **기능**: 대량 알림(전체 사용자 약 10만 명)과 긴급 알림(최대 100명)의 생성, 발송, 취소, 진행 상황 조회
- **목표**: 타임아웃이나 워커 종료에도 누락 없이 발송하고 중복 방지

```
클라이언트 → api → PostgreSQL ← worker(여러 대) → 외부 API

api       알림 생성, 조회, 시작, 취소 요청을 받아 DB에 저장
worker    api와 별도 프로세스로 실행, DB에서 대상을 찾아 발송하고 결과 저장
외부 API  사용자 목록 조회와 메시지 발송, mock 서버 사용
```

## 실행 방법

Docker Desktop을 실행한 뒤 아래 명령어 입력

```bash
docker compose up
```

- API 문서(Swagger): http://localhost:3000/docs
- 워커 3대로 실행: `docker compose up --scale worker=3`
- 새 코드를 받은 뒤 실행: `docker compose up --build`
- 종료: `docker compose down`, 데이터까지 삭제하려면 `docker compose down -v`
- 3000번 포트가 사용 중이면 `.env`에 `API_PORT=3001` 추가

## API

| 요청 | 설명 | 성공 |
|---|---|---|
| `POST /alarms` | 알림 생성, 발송은 시작하지 않음 | 201 |
| `GET /alarms` | 목록 조회, 상태 필터와 커서 페이지 | 200 |
| `GET /alarms/{id}` | 단건 조회, 발송 건수와 실패 이유별 인원 | 200 |
| `POST /alarms/{id}/start` | 발송 시작 | 202 |
| `POST /alarms/{id}/cancel` | 발송 취소, 이미 보낸 메시지는 취소되지 않음 | 202 |

- 발송 시작과 취소는 워커가 처리하므로 202로 응답, 진행 상황은 단건 조회로 확인
- 필드별 설명과 제한은 Swagger에서 확인, OpenAPI 3.0 문서는 http://localhost:3000/docs-json

### 요청·응답 예시

curl 명령은 macOS, Linux 기준이며 Windows에서는 Swagger로 실행

<details>
<summary><b>알림 생성</b></summary>

대량 알림은 전체 사용자에게, 긴급 알림은 지정한 1~100명에게 발송

```bash
# 대량 알림
curl -X POST http://localhost:3000/alarms \
  -H 'Content-Type: application/json' \
  -d '{"type":"BULK","title":"추석 이벤트 안내","body":"추석 이벤트가 시작되었습니다."}'

# 긴급 알림
curl -X POST http://localhost:3000/alarms \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 5f0c2c1e-7f0b-4a53-9f0e-1d2b3c4d5e6f' \
  -d '{"type":"URGENT","title":"결제 안내","body":"결제가 완료되었습니다.","recipientIds":["u_000001","u_000003","u_000003"]}'
```

긴급 알림의 응답

```json
{
  "success": true,
  "data": {
    "id": "2b86027a-0189-4a90-ae5b-6f2b0625512e",
    "type": "URGENT",
    "title": "결제 안내",
    "body": "결제가 완료되었습니다.",
    "status": "DRAFT",
    "createdAt": "2027-01-02T06:49:58.087Z",
    "recipients": { "requested": 3, "saved": 2, "duplicatedIds": ["u_000003"] }
  }
}
```

- `Idempotency-Key`(선택): 같은 키로 다시 요청해도 알림을 하나만 생성

</details>

<details>
<summary><b>목록 조회</b></summary>

```bash
curl 'http://localhost:3000/alarms?status=COMPLETED&limit=1'
```

```json
{
  "success": true,
  "data": {
    "alarms": [
      {
        "id": "fcddc2bd-e1fc-42c7-be0b-261ea6d717e6",
        "type": "URGENT",
        "title": "결제 안내",
        "status": "COMPLETED",
        "counts": { "total": 100, "sent": 99, "failed": 1, "canceled": 0, "duplicated": 0 },
        "createdAt": "2027-01-02T06:53:21.897Z",
        "startedAt": "2027-01-02T06:53:21.942Z",
        "cancelRequestedAt": null,
        "finishedAt": "2027-01-02T06:53:40.704Z"
      }
    ],
    "nextCursor": "fcddc2bd-e1fc-42c7-be0b-261ea6d717e6"
  }
}
```

- `status`, `cursor`, `limit`은 모두 선택이며, `limit`은 기본 20개에 최대 100개
- 다음 페이지는 응답의 `nextCursor`를 `cursor`에 넣어 요청, 마지막 페이지면 `null`

</details>

<details>
<summary><b>단건 조회</b></summary>

```bash
curl http://localhost:3000/alarms/<알림 ID>
```

```json
{
  "success": true,
  "data": {
    "id": "0984e2a1-c9d1-446e-9e48-f0c3628ba589",
    "type": "BULK",
    "title": "추석 이벤트 안내",
    "status": "COMPLETED",
    "counts": { "total": 100000, "sent": 99001, "failed": 999, "canceled": 0, "duplicated": 0 },
    "createdAt": "2027-01-02T06:48:19.693Z",
    "startedAt": "2027-01-02T06:48:19.723Z",
    "cancelRequestedAt": null,
    "finishedAt": "2027-01-02T07:26:06.490Z",
    "body": "추석 이벤트가 시작되었습니다.",
    "failures": [
      { "code": "RECIPIENT_BLOCKED", "count": 999 }
    ]
  }
}
```

| 상태 | 의미 |
|---|---|
| `DRAFT` | 발송 전 |
| `PREPARING` | 대량 알림의 수신자 저장 중 |
| `SENDING` | 발송 중 |
| `COMPLETED` | 모든 수신자의 결과 확정 |
| `CANCELING` | 취소 요청을 받고, 이미 보낸 요청의 결과를 확인하는 중 |
| `CANCELED` | 취소 완료 |

| 실패 이유 | 의미 |
|---|---|
| `RECIPIENT_BLOCKED` | 수신 거부 |
| `RECIPIENT_NOT_FOUND` | 없는 사용자 |
| `SEND_FAILED` | 그 외 발송 실패 |
| `RESULT_UNCONFIRMED` | 1시간 동안 발송 여부를 확인하지 못함, 실제로는 받았을 수 있음 |

</details>

<details>
<summary><b>발송 시작 및 취소</b></summary>

```bash
curl -X POST http://localhost:3000/alarms/<알림 ID>/start
curl -X POST http://localhost:3000/alarms/<알림 ID>/cancel
```

```json
{
  "success": true,
  "data": { "id": "2b86027a-0189-4a90-ae5b-6f2b0625512e", "status": "SENDING" }
}
```

</details>

<details>
<summary><b>에러 응답</b></summary>

모든 에러는 같은 형식, `code`로 구분

```json
{
  "success": false,
  "error": {
    "code": "ALARM_NOT_STARTABLE",
    "message": "발송 전인 알림만 시작할 수 있습니다.",
    "details": { "status": "CANCELED" }
  }
}
```

| HTTP | code | 상황 |
|---|---|---|
| 400 | `VALIDATION_FAILED` | 요청 값이 잘못됨, `details`에 필드와 이유 |
| 404 | `ALARM_NOT_FOUND` | 없는 알림 |
| 409 | `ALARM_NOT_STARTABLE`, `ALARM_NOT_CANCELABLE` | 지금 상태에서 할 수 없는 요청, `details`에 현재 상태 |
| 422 | `IDEMPOTENCY_KEY_REUSED` | 같은 멱등키로 다른 내용을 요청 |
| 500 | `INTERNAL_SERVER_ERROR` | 서버 오류 |

</details>

### API 테스트

[Swagger](http://localhost:3000/docs)에서 아래 순서로 실행

1. `POST /alarms`: 긴급 알림 생성
2. `POST /alarms/{id}/start`: 생성된 `id`로 발송 시작
3. `GET /alarms/{id}`: 발송 결과 확인, 완료되면 `status`가 `COMPLETED`

대량 알림은 외부 API 제한으로 10만 명 발송에 약 37분 소요

## 테스트 코드 실행

```bash
docker compose run --rm test
```

- 동시성 검증을 위해 실제 PostgreSQL을 사용하며, 테스트용 DB를 분리해 기존 데이터에 영향 없음
- 요청이 반드시 겹치도록 DB 잠금으로 모두 대기시킨 뒤 동시에 처리

| 테스트 조건 | 예상 결과 | 파일 |
|---|---|---|
| 발송 중 타임아웃 | 발송 내역을 먼저 조회하고, 내역이 있으면 재발송하지 않음 | [result-checker](test/result-checker.spec.ts) |
| 발송 중 워커 종료 | 다른 워커가 발송 결과를 확인해 이어서 처리 | [result-checker](test/result-checker.spec.ts) |
| 여러 워커가 동시에 발송 | 한 수신자에게 한 번만 발송 | [message-sender](test/message-sender.spec.ts) |
| 긴급 알림과 대량 알림이 함께 대기 | 긴급 알림 먼저 발송 | [message-sender](test/message-sender.spec.ts) |
| 외부 API의 일시 오류 | 간격을 늘려 재시도, 10번 실패하면 중단 | [message-sender](test/message-sender.spec.ts) |
| 외부 API의 429 응답 | 모든 워커가 발송을 잠시 중단 | [message-sender](test/message-sender.spec.ts) |
| 여러 워커가 동시에 발송 차례 요청 | 차례가 겹치지 않아 발송 속도 유지 | [rate-limiter](test/rate-limiter.spec.ts) |
| 수신자 저장 중 워커 종료 | 다른 워커가 다음 페이지부터 이어서 저장 | [recipient-loader](test/recipient-loader.spec.ts) |
| 발송 중 취소 | 실제 발송 결과와 건수 일치 | [alarm-finisher](test/alarm-finisher.spec.ts) |
| 발송 시작과 취소를 동시에 요청 | 취소가 먼저면 시작 거부, 시작이 먼저면 발송을 멈추고 취소 | [alarm-actions](test/alarm-actions.spec.ts) |
| 같은 멱등키로 동시에 요청 | 알림을 하나만 생성 | [idempotency](test/idempotency.spec.ts) |

10만 명 발송과 워커 강제 종료를 직접 실행한 결과: [docs/measurements](docs/measurements/README.md)

## 기술 스택

| 구분 | 기술 |
|---|---|
| 언어, 프레임워크 | TypeScript 5, Node.js 24, NestJS 11 |
| DB | PostgreSQL 17, TypeORM 0.3 |
| 검증, 문서 | class-validator, Swagger |
| 테스트 | Jest, Supertest |
| 실행, CI | Docker Compose, GitHub Actions |

### Node.js 24, NestJS 11

- 발송은 응답을 기다리는 시간이 대부분이라, 적은 스레드로 여러 요청을 동시에 처리하는 Node.js에 적합
- NestJS는 HTTP 서버 없이도 실행할 수 있어, 설정과 DB 코드를 공유하면서 api와 worker를 별도 프로세스로 분리
- NestJS 12는 2026년 8월 출시로 검증된 기간이 짧고, 10은 2026년 1월 이후 업데이트가 없어 11 버전 선택

### PostgreSQL 17

- 외부 API 제한으로 초당 약 48건만 처리할 수 있어, Redis나 메시지 큐 없이 DB만 사용
- 발송 상태와 대기열을 한 DB에서 관리해 둘이 어긋나지 않음
- BullMQ에서 제공하는 재시도와 우선순위는 직접 구현, 외부 API 제한이 크게 늘어나면 메시지 큐 재검토

### TypeORM 0.3

- NestJS 공식 모듈이 있어 설정이 단순하고, 동시성이 중요한 쿼리는 SQL로 직접 작성
- 1.x는 2026년 5월 출시로 검증된 기간이 짧아 0.3 버전 선택

## 핵심 설계 결정

- 설계 이유: [docs/design.md](docs/design.md)
- 측정 방법과 결과: [docs/measurements](docs/measurements/README.md)

### 타임아웃

- **문제**: 타임아웃된 36건을 조회해 보니 모두 실제로 발송되어, 실패로 보고 재발송하면 중복 발생
- **선택**: 결과를 모르는 상태(`UNKNOWN`)로 저장하고 5초 뒤 발송 내역을 조회, 내역이 없을 때만 재발송
- **변경**: 확인될 때까지 계속 조회하는 설계에서 1시간 제한으로 변경, 외부 API가 복구되지 않으면 알림이 끝나지 않기 때문
- **한계**: 외부 API의 발송 내역이 사라지면 중복을 막을 수 없어, 재발송한 건은 다시 조회해 2건 이상이면 중복 건수에 포함
- **관련 문서**: [결과를 모르는 발송의 처리](docs/design.md#타임아웃), [타임아웃 3초와 10초 비교](docs/measurements/README.md#http-타임아웃)

### 워커 다중화

- **문제**: 워커가 한 대뿐이면 종료됐을 때 모든 발송 중단
- **선택**: 작업 상태를 DB에 저장하고 모든 워커가 같은 작업을 반복, 10만 명 발송 중 3대 중 1대를 강제 종료해도 누락과 중복 0건
- **한계**: 외부 API 제한으로 워커를 늘려도 발송 속도는 동일
- **관련 문서**: [워커가 반복하는 작업](docs/design.md#처리-흐름), [10만 명 발송 결과](docs/measurements/README.md#10만-명-발송)

### 동시 발송

- **문제**: 여러 워커가 같은 수신자를 동시에 고르면 중복 발송
- **선택**: `FOR UPDATE SKIP LOCKED`로 서로 다른 수신자를 선택, 외부 API를 기다리는 동안 DB를 잠그지 않도록 점유 기록을 먼저 저장한 뒤 발송
- **관련 문서**: [수신자 점유 방식](docs/design.md#수신자-점유), [동시 점유 성능](docs/measurements/README.md#발송-성능)

### 워커 종료

- **문제**: 요청을 보낸 직후 종료되면 발송 여부를 알 수 없음
- **선택**: 점유 시간 30초가 지나면 다른 워커가 이어받고, 재발송하지 않고 발송 내역부터 조회
- **트레이드오프**: 종료된 워커가 보내던 건은 결과 확정이 30초 이상 늦어짐
- **관련 문서**: [종료된 워커의 발송 확인](docs/design.md#워커-종료), [워커 강제 종료 결과](docs/measurements/README.md#장애와-취소)

### 발송 속도

- **문제**: 워커마다 속도를 제한하면 워커를 늘릴 때 외부 API 제한인 초당 50건 초과
- **선택**: 모든 워커가 DB의 한 행에서 다음 발송 시각을 받아 합계 초당 48건 유지, 429를 받으면 모두 대기
- **한계**: 순간적으로 50건을 조금 넘을 수 있고(측정 최대 51건), 제한이 크게 늘어나면 이 행이 병목이 될 수 있음
- **관련 문서**: [워커 간 속도 제한 공유](docs/design.md#속도-제한), [초당 발송량 측정](docs/measurements/README.md#초당-발송량)

### 긴급 알림

- **문제**: 10만 명 발송에 약 37분이 걸려, 순서대로 보내면 인증번호 같은 긴급 알림도 그만큼 대기
- **선택**: 발송할 때마다 긴급 알림을 먼저 선택, 10만 명 발송 중에도 긴급 100명 중 99명에게 5.8초 안에 발송 (1명은 수신 거부)
- **트레이드오프**: 긴급 알림이 계속 들어오면 대량 알림 지연
- **관련 문서**: [발송 순서](docs/design.md#발송-순서), [대량 발송 중 긴급 발송 결과](docs/measurements/README.md#10만-명-발송)

### 발송 시작과 취소

- **문제**: 상태를 조회한 뒤 변경하면 그 사이 다른 요청이 끼어들 수 있음
- **선택**: 현재 상태를 조건으로 건 UPDATE로 확인과 변경을 한 번에 처리, 조건에 맞지 않으면 409
- **트레이드오프**: 이미 보낸 요청의 결과를 확인해야 해서 취소가 바로 끝나지 않음, 10만 명 발송 중 취소에 16초 소요
- **관련 문서**: [동시 요청과 취소 중 상태](docs/design.md#취소와-완료), [발송 중 취소 결과](docs/measurements/README.md#장애와-취소)

### API 설계

- **문제**: 상태를 직접 수정하는 API는 발송 중인 알림을 완료로 바꾸는 등 잘못된 변경 가능
- **선택**: 시작과 취소를 별도 경로로 제공, 생성은 멱등키로 중복 요청 방지, 목록은 조회 중 새 알림이 추가돼도 누락과 중복이 없는 커서 방식
- **한계**: 멱등키 없이 생성을 다시 요청하면 같은 알림이 두 개 생성
- **관련 문서**: [경로, 멱등키, 커서](docs/design.md#api)

### 데이터 처리와 성능

- **문제**: 발송할 때마다 건수를 더하면 초당 48건이 알림 한 행을 함께 수정하며 대기
- **선택**: 워커가 5초마다 수신자 상태를 다시 집계(10만 명에 약 20ms), 진행 중인 알림만 담는 인덱스로 발송 대상 조회 시간 단축(6.3ms에서 3.3ms)
- **변경**: 발송 중 단건 조회에서 실패 건수와 이유별 합이 다른 문제를 발견, 저장된 값 대신 조회할 때 센 값으로 통일
- **트레이드오프**: 발송 중에는 목록의 건수가 몇 초 지연
- **관련 문서**: [건수 집계와 완료 판단](docs/design.md#완료-판단과-건수-집계), [10만 명 집계 시간](docs/measurements/README.md#발송-성능), [인덱스 추가 전후 비교](docs/measurements/README.md#진행-중인-알림-인덱스)

## 요구사항 해석

| 항목 | 결정 | 이유 |
|---|---|---|
| 완료 기준 | 일부가 실패해도 `COMPLETED`, 성공과 실패 건수를 함께 제공 | 수신 거부 사용자가 항상 있어 전원 성공을 기다리면 끝나지 않음 |
| 전체 사용자의 기준 시점 | 발송 시작 후 목록을 받아 저장한 사용자 | 전체 인원이 정해져야 완료를 판단할 수 있음 |
| 취소 범위 | 아직 보내지 않은 수신자만 취소 | 이미 보낸 메시지는 되돌릴 수 없음 |
| 발송 여부를 계속 확인할 수 없는 경우 | 1시간 뒤 실패로 끝내고 이유를 따로 표시 | 외부 API가 복구되지 않으면 알림이 끝나지 않음 |
| 긴급 알림의 중복 수신자 | 한 번만 저장하고 응답으로 안내 | 요청을 거부하면 긴급한 발송이 늦어짐 |
| 긴급 알림의 없는 수신자 | 생성할 때 확인하지 않고 발송할 때 실패로 기록 | 외부 API에 사용자 한 명을 조회하는 기능이 없음 |
| 제목의 용도 | 목록에서 알림을 구분하는 용도, 수신자에게는 발송하지 않음 | 외부 API가 본문만 받음 |
| 입력 길이 | 제목 100자, 본문 2,000자 | 정해진 제한이 없어 임의로 결정 |

## 한계와 개선 방향

### 미구현 기능

| 기능 | 제외 이유 | 구현 방향 |
|---|---|---|
| 로그인과 권한 | 요구사항에 미포함 | 담당자 권한에 따른 시작·취소 제한, 요청자 기록 |
| 수신자별 결과 조회 | 전체 건수와 실패 이유로 진행 상황 확인 가능 | 상태별 필터를 지원하는 목록 API 추가 |
| 실패가 많을 때 자동 중지 | 정상 실패율 기준의 근거 부족 | 최근 실패율이 기준을 넘으면 발송 중지, 담당자에게 알림 |
| 예약 발송 | 요구사항에 미포함 | 시작 시각 저장, 워커가 해당 시각에 발송 시작 |

### 운영 시 고려 사항

- **데이터 보관 기간**: 대량 알림마다 수신자 10만 건 누적, 기간이 지난 데이터의 삭제 또는 분리 필요
- **모니터링**: 현재 로그로만 확인 가능, 429 횟수와 결과를 모르는 건수, 오래 걸리는 취소의 지표 수집 필요
- **배포 순서**: DB 구조 변경 시 이전 버전 워커와의 충돌 방지를 위해 워커 중지 후 마이그레이션 실행
- **재시도 순서**: 일시 오류가 난 수신자는 미발송 수신자 다음에 재시도, 대량 발송에서는 30분 이상 지연 가능
