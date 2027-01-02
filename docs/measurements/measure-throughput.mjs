// 워커와 mock 서버 사이에서 요청을 그대로 전달하며 발송 요청의 도착 시각 기록
import { createServer, request } from 'node:http';

const TARGET_URL = process.env.TARGET_URL ?? 'http://mock:4000';
const SECONDS = Number(process.env.SECONDS ?? 60);
// 워커의 HTTP 타임아웃(10초)까지 지나야 응답 결과를 모두 알 수 있음
const WAIT_SECONDS = 12;

let sends;

createServer((req, res) => {
  const at = performance.now();
  const send = { at };
  if (req.method === 'POST' && req.url === '/v1/messages') {
    if (!sends) {
      sends = [];
      setTimeout(report, (SECONDS + WAIT_SECONDS) * 1000);
    }
    if (at - (sends[0]?.at ?? at) < SECONDS * 1000) sends.push(send);
  }

  const { method, headers } = req;
  const upstream = request(
    new URL(req.url, TARGET_URL),
    { method, headers },
    (response) => {
      send.status = response.statusCode;
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    },
  );
  upstream.on('error', () => res.destroy());
  // 워커가 기다리다 끊으면 mock 서버와의 연결도 끊음
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}).listen(4000);

function report() {
  const times = sends.map(({ at }) => at);
  const last = times.at(-1);
  // 요청마다 그 시각부터 1초 동안 도착한 건수, 1초를 채우지 못하는 마지막 구간은 제외
  const counts = times
    .filter((start) => start + 1000 <= last)
    .map((start) => times.filter((t) => t >= start && t < start + 1000).length);
  const over = counts.filter((count) => count > 50).length;

  console.log({
    '측정 시간(초)': Number(((last - times[0]) / 1000).toFixed(1)),
    '발송 요청': times.length,
    '초당 평균': Number(
      ((times.length - 1) / ((last - times[0]) / 1000)).toFixed(1),
    ),
    '1초 최대': Math.max(...counts),
    '50건 초과 구간': `${((over / counts.length) * 100).toFixed(1)}%`,
    '429 응답': sends.filter(({ status }) => status === 429).length,
  });
  sends = undefined;
}
