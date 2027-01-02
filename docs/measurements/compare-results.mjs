// 사용법: node docs/measurements/compare-results.mjs <알림 ID>
import { execFileSync } from 'node:child_process';

const BASE_URL = process.env.MOCK_URL ?? 'http://localhost:14000';
// 조회 한 건에 약 0.3초가 걸려, 10만 건을 1분 안팎에 끝내기 위한 값
const CONCURRENCY = 600;
const MAX_TRIES = 5;

const alarmId = process.argv[2] ?? '';
// SQL에 그대로 넣으므로 형식 확인
if (!/^[0-9a-f-]{36}$/.test(alarmId)) {
  console.error('사용법: node docs/measurements/compare-results.mjs <알림 ID>');
  process.exit(1);
}

function loadRecipients() {
  const query = `SELECT user_id, status, message_id FROM alarm_recipients WHERE alarm_id = '${alarmId}'`;
  const output = execFileSync(
    'docker',
    // prettier-ignore
    ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'alarm', '-d', 'alarm', '-At', '-c', query],
    { encoding: 'utf8', maxBuffer: 100 * 1024 * 1024 },
  );
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [userId, status, messageId] = line.trim().split('|');
      return { userId, status, messageId };
    });
}

async function findMessages(userId) {
  const query = new URLSearchParams({ clientRef: `${alarmId}:${userId}` });
  for (let tries = 1; ; tries++) {
    try {
      const response = await fetch(`${BASE_URL}/v1/messages?${query}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()).messages;
    } catch (error) {
      if (tries === MAX_TRIES) throw error;
    }
  }
}

function judge({ status, messageId }, messages) {
  if (messages.length > 1) return '중복';
  if (status === 'SENT') {
    if (messages.length === 0) return '누락';
    return messages[0].messageId === messageId ? '일치' : '불일치';
  }
  if (status === 'FAILED' || status === 'CANCELED') {
    return messages.length === 0 ? '일치' : '불일치';
  }
  return '미확정';
}

const recipients = loadRecipients();
const summary = new Map();
let next = 0;

async function compare() {
  while (next < recipients.length) {
    const recipient = recipients[next++];
    const messages = await findMessages(recipient.userId);
    const row = {
      'DB 결과': recipient.status,
      '발송 내역': `${messages.length}건`,
      판정: judge(recipient, messages),
    };
    const key = Object.values(row).join();
    const count = summary.get(key)?.인원 ?? 0;
    summary.set(key, { ...row, 인원: count + 1 });
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, compare));
console.table([...summary.values()]);
