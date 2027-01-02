# 알림 발송 시스템

- **기능**: 대량 알림(전체 사용자 약 10만 명)과 긴급 알림(요청당 최대 100명)의 생성, 발송, 취소, 진행 상황 조회
- **목표**: 타임아웃이나 워커 종료에도 발송을 이어가고 누락과 중복 최소화

```
클라이언트 → api → PostgreSQL ← worker(여러 대) → 외부 API

api       알림 생성, 조회, 시작, 취소 요청을 받아 DB에 저장
worker    api와 별도 프로세스로 실행, DB에서 대상을 찾아 발송하고 결과 저장
외부 API  사용자 목록 조회와 메시지 발송, mock 서버 사용
```

## 상세 문서

- **설계 이유**: [docs/design.md](docs/design.md), 결정마다 문제와 선택, 트레이드오프, 한계 정리
- **측정 방법과 결과**: [docs/measurements](docs/measurements/README.md), 가설과 실제 측정값, 다시 측정하는 방법 정리
- **트러블슈팅**: [docs/troubleshooting.md](docs/troubleshooting.md), 발견한 문제의 원인과 해결, 확인 결과 정리

## 주요 실행 결과

로컬 Docker에서 워커 3대와 mock 서버 기본 설정으로 측정, 10만 명 발송은 2차 실험 기준

| 검증 항목 | 결과 |
|---|---|
| [10만 명 발송](docs/measurements/README.md#10만-명-발송) | 수신자 저장부터 완료까지 37분 47초, 성공 99,001명, 수신 거부 999명 |
| [초당 발송량](docs/measurements/README.md#초당-발송량) (별도 실험) | 60초 동안 평균 47.8건, 1초 최대 51건, 429 응답 0건 |
| [발송 중 워커 1대 강제 종료](docs/measurements/README.md#워커-강제-종료) | 보내던 5명 모두 발송 내역이 있어 재발송 없이 처리 |
| [발송 결과 대조](docs/measurements/README.md#발송-결과-대조) | 수신자 10만 명을 mock 서버 발송 내역과 대조한 결과 누락과 중복 각 0건 |
| [대량 발송 중 긴급 알림](docs/measurements/README.md#대량-발송-중-긴급-알림) | 누적 105명 중 104명에게 5.8초 안에 발송, 1명 수신 거부 |
| [발송 중 취소](docs/measurements/README.md#발송-중-취소) (별도 실험) | 10만 명 발송 중 취소 요청 후 16초 만에 취소 완료 |

## 실행 방법

### Docker Compose 실행

Docker Desktop을 실행한 뒤 저장소 루트에서 아래 명령어 입력

```bash
docker compose up
```

- 워커 3대로 실행: `docker compose up --scale worker=3`
- 새 코드를 받은 뒤 실행: `docker compose up --build`
- 종료: `docker compose down`, 데이터까지 삭제하려면 `docker compose down -v`
- 사용 포트는 API `3000`, PostgreSQL `15432`, mock 서버 `14000`
- 3000번 포트가 사용 중이면 `.env`에 `API_PORT=3001` 추가 후 [Swagger](http://localhost:3001/docs)와 API 모두 3001번 포트로 접속

### Swagger로 동작 확인

[Swagger](http://localhost:3000/docs)에서 각 요청을 펼쳐 `Try it out` 선택 후 `Execute`로 실행

1. `POST /alarms`에서 **긴급 알림 (지정한 사용자)** 예시를 선택해 생성
2. 응답의 `data.recipients`에서 ID 3개 중 중복을 제외한 2명 저장 확인
3. `POST /alarms/{id}/start`에 생성 응답의 `data.id`를 넣어 발송 시작
4. `GET /alarms/{id}`로 같은 알림을 조회해 `COMPLETED`가 되면 `counts.sent`와 `counts.failed`의 합이 2인지 확인

### 대량 발송 중 긴급 알림과 취소 확인

1. `POST /alarms`에서 **대량 알림 (전체 사용자)** 예시로 생성하고 발송 시작
2. 대량 알림을 단건 조회해 `PREPARING`에서 `SENDING`으로 바뀌고(수신자 저장에 15~36초) `counts.sent`가 증가하는지 확인
3. 위 순서대로 긴급 알림을 새로 생성하고 발송해, 대량 발송 중에 긴급 알림이 먼저 완료되는지 확인
4. `POST /alarms/{id}/cancel`에 **대량 알림 ID**를 넣어 취소 요청
5. 대량 알림을 다시 조회해 `CANCELING`에서 `CANCELED`로 바뀌면 `counts`에서 `sent + failed + canceled = total`(100,000명) 확인

취소하지 않으면 10만 명 발송 완료까지 약 38분 소요

## API

### API 목록

| 요청 | 설명 | 성공 |
|---|---|---|
| `POST /alarms` | 알림 생성, 발송은 시작하지 않음 | 201 |
| `POST /alarms/{id}/start` | 발송 시작 | 202 |
| `GET /alarms/{id}` | 단건 조회, 발송 건수와 실패 이유별 인원 | 200 |
| `POST /alarms/{id}/cancel` | 발송 취소, 이미 보낸 메시지는 취소되지 않음 | 202 |
| `GET /alarms` | 목록 조회, 상태 필터와 커서 페이지 | 200 |

- 시작과 취소는 요청을 접수하면 202로 응답, 진행 상황은 단건 조회로 확인
- 필드별 설명과 제한은 [Swagger](http://localhost:3000/docs)와 [OpenAPI 3.0 문서](http://localhost:3000/docs-json)에서 확인

### 요청·응답 예시

- curl 명령은 macOS, Linux 기준이며 Windows에서는 Swagger로 실행
- 발송 시작 예시에서 `ALARM_ID`에 생성 응답의 `data.id`를 넣고, 단건 조회에도 같은 값 사용
- 취소는 발송 중인 대량 알림의 ID 사용, 수신자가 적은 긴급 알림은 금방 완료돼 취소하면 409

<details>
<summary><b>알림 생성</b></summary>

대량 알림은 전체 사용자 대상, 긴급 알림은 지정한 1~100명 대상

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

- `Idempotency-Key`(선택)는 같은 알림의 생성 요청을 재시도할 때만 재사용
- 같은 키와 같은 내용이면 처음 생성 응답을 반환, 새 알림을 만들 때는 키를 바꾸거나 생략

</details>

<details>
<summary><b>발송 시작</b></summary>

```bash
ALARM_ID='2b86027a-0189-4a90-ae5b-6f2b0625512e'
curl -X POST "http://localhost:3000/alarms/$ALARM_ID/start"
```

긴급 알림은 바로 `SENDING`, 대량 알림은 수신자 저장을 위해 `PREPARING`으로 변경

```json
{
  "success": true,
  "data": { "id": "2b86027a-0189-4a90-ae5b-6f2b0625512e", "status": "SENDING" }
}
```

</details>

<details>
<summary><b>단건 조회</b></summary>

```bash
curl "http://localhost:3000/alarms/$ALARM_ID"
```

대량 알림이 완료된 경우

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
| `COMPLETED` | 모든 수신자의 결과 확정, 일부 실패 포함 |
| `CANCELING` | 발송 대기 중인 수신자를 취소하고 진행 중인 발송의 결과를 확인하는 중 |
| `CANCELED` | 취소 완료 |

| 실패 이유 | 의미 |
|---|---|
| `RECIPIENT_BLOCKED` | 수신 거부 |
| `RECIPIENT_NOT_FOUND` | 없는 사용자 |
| `SEND_FAILED` | 그 외 발송 실패 |
| `RESULT_UNCONFIRMED` | 확인 기한이 지나도 발송 여부를 확인하지 못함, 실제로는 받았을 수 있음 |

</details>

<details>
<summary><b>발송 취소</b></summary>

```bash
ALARM_ID='28e69619-944d-4592-a643-31fd54d9902e'
curl -X POST "http://localhost:3000/alarms/$ALARM_ID/cancel"
```

발송 전이면 바로 `CANCELED`, 준비 중이거나 발송 중이면 `CANCELING`으로 변경

```json
{
  "success": true,
  "data": { "id": "28e69619-944d-4592-a643-31fd54d9902e", "status": "CANCELING" }
}
```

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

## 요구사항 해석

| 항목 | 결정 | 이유 |
|---|---|---|
| 완료 기준 | 일부가 실패해도 `COMPLETED`, 성공과 실패 건수를 함께 제공 | 수신 거부 등으로 발송할 수 없는 사용자가 있음 |
| 전체 사용자 | 발송 시작 후 외부 API에서 조회해 저장한 사용자 | 전체 인원이 정해져야 완료를 판단할 수 있음 |
| 취소 범위 | 발송 대기 중인 수신자를 취소하고 진행 중인 건은 결과 확인 | 이미 발송된 메시지는 되돌릴 수 없음 |
| 발송 여부를 확인할 수 없는 경우 | `UNKNOWN`으로 바뀐 시점부터 [확인 기한](docs/design.md#확인-기한)을 1시간으로 설정 | 외부 API 장애가 길어질 때 결과 확인을 끝낼 기준이 필요 |
| 긴급 알림의 중복 수신자 | 한 번만 저장하고 응답으로 안내 | 요청을 거부하면 긴급한 발송이 늦어짐 |
| 긴급 알림의 없는 수신자 | 생성할 때 확인하지 않고 발송할 때 실패로 기록 | 외부 API에 사용자 한 명을 조회하는 기능이 없음 |
| 제목의 용도 | 목록에서 알림을 구분하는 용도, 수신자에게는 발송하지 않음 | 외부 API가 본문만 받음 |
| 입력 길이 | 제목 100자, 본문 2,000자 | 정해진 제한이 없어 임의로 결정 |

## 기술 스택과 선택 이유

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

### PostgreSQL 17

- 외부 API 제한이 초당 50건이고 [수신자 점유 쿼리의 중앙값이 2.2ms](docs/measurements/README.md#수신자-점유)라 PostgreSQL을 대기열로 사용
- 수신자의 발송 상태로 다음 작업을 정해, 별도 큐와 DB의 상태를 맞추는 작업이 필요 없음
- BullMQ에서 제공하는 재시도와 우선순위는 직접 구현, 외부 API 제한이 크게 늘어나면 메시지 큐 재검토

### TypeORM 0.3

- NestJS 공식 모듈이 있어 설정이 단순하고, 동시성이 중요한 쿼리는 SQL로 직접 작성

## 핵심 설계 결정

### 워커 다중화와 장애 복구

- 한 페이지의 수신자(최대 1,000명)와 다음 커서를 한 트랜잭션으로 저장해, 워커가 종료돼도 다른 워커가 이어서 저장
- `FOR UPDATE SKIP LOCKED`로 서로 다른 수신자를 점유하고 DB 잠금을 푼 뒤 외부 API 호출
- 발송 중 워커가 종료되면 점유 시간 30초가 지난 뒤 다른 워커가 발송 내역부터 확인
- 점유한 뒤 20초가 지나면 발송하지 않아, 멈췄다 돌아온 워커의 중복 발송 방지
- [워커가 반복하는 작업](docs/design.md#처리-흐름) · [수신자 저장](docs/design.md#페이지-단위-저장과-복구) · [수신자 점유](docs/design.md#수신자-점유) · [워커 종료](docs/design.md#워커-종료)

### 타임아웃과 중복 방지

- 각 2,160건씩 발송해 비교한 결과, 타임아웃을 3초에서 10초로 늘리자 응답을 받지 못한 건이 160건에서 36건으로 감소
- 발송 내역을 조회해 보니 3초 설정에서는 160건 중 152건, 10초 설정에서는 36건 모두 실제 발송됨
- 타임아웃된 건은 `UNKNOWN`으로 저장하고 5초 뒤 `clientRef`로 발송 내역 조회, 내역이 없을 때만 재발송
- 내역이 없어 재발송한 건은 성공 응답을 받아도 한 번 더 조회해 내역이 2건 이상이면 중복으로 기록
- [결과 확인](docs/design.md#결과-확인) · [타임아웃 3초와 10초 비교](docs/measurements/README.md#http-타임아웃)

### 발송 속도 제한

- 워커마다 속도를 제한하면 워커 수만큼 발송량이 늘어, DB 한 행에서 모든 워커의 다음 발송 시각을 관리
- 초당 50건 제한에 여유를 두고 48건으로 설정, 워커 3대로 60초 동안 측정한 결과 평균 47.8건, 1초 최대 51건
- 429를 받으면 다음 발송 시각을 `Retry-After` 이후로 미룸
- [속도 제한](docs/design.md#속도-제한) · [초당 발송량 측정](docs/measurements/README.md#초당-발송량)

### 긴급 알림 우선 처리

- 대량 알림 수신자를 미리 점유하면 긴급 알림이 늦어져, 발송 차례를 얻을 때마다 긴급 알림부터 한 명씩 선택
- 긴급 알림이 계속 들어오면 대량 알림 지연
- [발송 순서](docs/design.md#발송-순서) · [대량 발송 중 긴급 발송 결과](docs/measurements/README.md#대량-발송-중-긴급-알림)

### 발송 시작과 취소

- 시작과 취소가 동시에 들어와도 현재 상태를 `UPDATE`의 조건에 넣어 확인과 변경을 한 번에 처리
- 취소 요청이 들어오면 새 수신자 점유를 멈추고, 진행 중인 발송의 결과를 확인한 뒤 취소 완료
- [동시 요청과 취소 중 상태](docs/design.md#취소와-완료) · [발송 중 취소 결과](docs/measurements/README.md#발송-중-취소)

### API 설계

- 상태를 직접 수정하는 API는 발송 중인 알림을 완료로 바꾸는 등 잘못된 변경이 가능해, 시작과 취소를 별도 경로로 제공
- 응답을 받지 못해 생성을 다시 요청해도 알림이 두 개 생기지 않도록 멱등키 지원, 키가 없으면 중복 생성 가능
- 목록은 조회 중 알림이 추가되거나 상태가 바뀌어도 중복과 누락이 없도록 커서 방식 사용, 페이지 번호로 이동 불가
- [경로, 멱등키, 목록 커서](docs/design.md#api-설계)

### 데이터 처리와 성능

- 여러 워커가 발송할 때마다 알림 한 행을 함께 수정하며 대기하는 것을 피하려고 5초마다 수신자 상태를 집계
- 발송 중 건수는 몇 초 늦을 수 있음, 단건 조회의 실패 건수는 이유별 합과 일치하도록 조회 시점에 집계
- 진행 중인 알림만 담는 인덱스를 추가해 수신자 점유 쿼리의 중앙값이 4.7ms에서 2.2ms로 단축
- [완료 판단과 건수 집계](docs/design.md#완료-판단과-건수-집계) · [10만 명 집계 시간](docs/measurements/README.md#건수-집계와-실패-이유-조회) · [인덱스 추가 전후 비교](docs/measurements/README.md#진행-중인-알림-인덱스)

## 테스트

### 자동화 테스트 실행

```bash
docker compose run --rm test
```

- 동시성 검증을 위해 실제 PostgreSQL을 사용하고 테스트용 DB를 따로 생성, `DATABASE_URL`에 설정된 DB는 사용하지 않음
- 시작과 취소, 멱등키 테스트는 요청이 반드시 겹치도록 DB 잠금으로 모두 대기시킨 뒤 동시에 처리

### 주요 검증 항목

| 테스트 조건 | 예상 결과 | 파일 |
|---|---|---|
| 발송 중 타임아웃 | 발송 내역을 먼저 조회하고, 내역이 있으면 재발송하지 않음 | [result-checker](test/result-checker.spec.ts) |
| 발송 중 워커의 점유 시간 만료 | 발송 내역부터 조회하고, 내역이 있으면 성공으로 확정 | [result-checker](test/result-checker.spec.ts) |
| 점유한 뒤 20초 넘게 멈췄다 돌아온 워커 | 발송하지 않음 | [message-sender](test/message-sender.spec.ts) |
| 다른 워커가 조회 중인 수신자의 확인 기한 만료 | 실패로 끝내지 않고 조회 결과에 따라 확정 | [result-checker](test/result-checker.spec.ts) |
| 여러 워커가 동시에 수신자 선택 | 같은 수신자를 두 워커가 동시에 점유하지 않음 | [message-sender](test/message-sender.spec.ts) |
| 긴급 알림과 대량 알림이 함께 대기 | 긴급 알림 먼저 발송 | [message-sender](test/message-sender.spec.ts) |
| 외부 API의 500, 503 응답 | 간격을 늘려 재시도, 10번째 시도도 실패하면 중단 | [message-sender](test/message-sender.spec.ts) |
| 외부 API의 429 응답 | 시도 횟수에 포함하지 않고 발송 중지 요청, 이후 예약하는 워커의 차례도 지연 | [message-sender](test/message-sender.spec.ts), [rate-limiter](test/rate-limiter.spec.ts) |
| 여러 워커가 동시에 발송 차례 요청 | 초당 48건 설정에서 96건을 예약하면 다음 발송 시각이 2초 뒤로 이동 | [rate-limiter](test/rate-limiter.spec.ts) |
| 수신자 저장 중 워커 종료 | 다른 워커가 다음 페이지부터 이어서 저장 | [recipient-loader](test/recipient-loader.spec.ts) |
| 발송 중 취소 | 모의 발송 횟수와 성공 건수가 일치하고 남은 수신자는 취소 | [alarm-finisher](test/alarm-finisher.spec.ts) |
| 발송 시작과 취소를 동시에 요청 | 취소가 먼저면 시작 거부, 시작이 먼저면 발송을 멈추고 취소 | [alarm-actions](test/alarm-actions.spec.ts) |
| 같은 멱등키로 동시에 요청 | 알림을 하나만 생성 | [idempotency](test/idempotency.spec.ts) |

- **워커 강제 종료**: [실행 방법](docs/measurements/README.md#워커-강제-종료-방법), 발송 중인 워커를 종료하고 다른 워커가 이어서 처리하는지 확인
- **발송 결과 대조**: [실행 방법](docs/measurements/README.md#발송-결과-대조), DB에 저장된 결과와 mock 서버의 발송 내역을 비교해 누락과 중복 확인

## 한계와 개선 방향

### 현재 구조의 한계

- **중복 발송**: 워커가 발송 직전에 멈췄다 돌아오거나 외부 발송 내역이 사라지면 중복 가능, [중복 확인](docs/design.md#재발송과-중복-확인)이 끝난 뒤 발생한 중복은 건수에 포함되지 않음
- **속도 제한**: 요청이 몰리면 순간적으로 초당 50건을 넘을 수 있고, 429를 받기 전에 이미 차례를 얻은 워커는 예정대로 발송 가능
- **취소 범위**: 취소 전에 워커가 점유한 수신자에게는 취소 요청 이후에도 발송 가능
- **결과 오판**: 1시간 동안 발송 내역을 확인하지 못하면, 실제로 받은 수신자도 `RESULT_UNCONFIRMED`로 남을 수 있음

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
