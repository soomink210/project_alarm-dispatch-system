// 사용법: node docs/measurements/measure-mock.mjs <초당 건수> <초> <타임아웃 ms>
const [perSecond = 48, seconds = 45, timeoutMs = 10_000] = process.argv
  .slice(2)
  .map(Number);
const BASE_URL = process.env.MOCK_URL ?? 'http://localhost:14001';
const alarmId = `measure-${Date.now()}`;

async function send(i) {
  await new Promise((resolve) => setTimeout(resolve, (i * 1000) / perSecond));
  const recipientId = `u_${String(i + 1).padStart(6, '0')}`;
  const clientRef = `${alarmId}:${recipientId}`;
  const startedAt = performance.now();
  const status = await fetch(`${BASE_URL}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ alarmId, recipientId, body: '측정', clientRef }),
    signal: AbortSignal.timeout(timeoutMs),
  }).then(
    (response) => response.status,
    (error) => error.name,
  );
  return { clientRef, status, ms: performance.now() - startedAt };
}

async function wasSent({ clientRef }) {
  const query = new URLSearchParams({ clientRef });
  const response = await fetch(`${BASE_URL}/v1/messages?${query}`);
  return (await response.json()).messages.length > 0;
}

const results = await Promise.all(
  Array.from({ length: perSecond * seconds }, (_, i) => send(i)),
);

const times = results
  .filter(({ status }) => status === 202)
  .map(({ ms }) => Math.round(ms))
  .sort((a, b) => a - b);
console.log('정상 응답 시간(ms)', {
  중앙값: times[Math.floor(times.length * 0.5)],
  '95%': times[Math.floor(times.length * 0.95)],
  최대: times.at(-1),
});

// 늦게 처리되는 건까지 기록되도록 5초 뒤 조회
await new Promise((resolve) => setTimeout(resolve, 5000));
const summary = {};
for (const [status, group] of Map.groupBy(results, (r) => r.status)) {
  // 성공 응답은 일부만 조회, 나머지는 실제 발송 여부를 모두 확인
  const targets = status === 202 ? group.slice(0, 200) : group;
  const sent = await Promise.all(targets.map(wasSent));
  summary[status] = {
    건수: group.length,
    조회: sent.length,
    '실제 발송됨': sent.filter(Boolean).length,
  };
}
console.table(summary);
