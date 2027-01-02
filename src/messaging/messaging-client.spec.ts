import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { ConfigService } from '@nestjs/config';
import { MessagingClient } from './messaging-client';

describe('MessagingClient', () => {
  let server: Server;
  let client: MessagingClient;
  let requestedUrl: string | undefined;
  let handle: (req: IncomingMessage, res: ServerResponse) => unknown;

  beforeAll(async () => {
    server = createServer((req, res) => {
      requestedUrl = req.url;
      void handle(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    client = new MessagingClient(
      new ConfigService({ MESSAGING_API_URL: `http://127.0.0.1:${port}` }),
    );
  });

  afterAll(() => server.close());

  const respond = (status: number, body: unknown, headers = {}) => {
    handle = (_, res) =>
      res.writeHead(status, headers).end(JSON.stringify(body));
  };

  it('수신자 ID와 다음 커서만 돌려준다', async () => {
    respond(200, {
      users: [{ id: 'u_1', name: '이름', phone: '번호' }],
      nextCursor: 'a+b',
    });

    await expect(client.findUsers(null)).resolves.toEqual({
      userIds: ['u_1'],
      nextCursor: 'a+b',
    });
    expect(requestedUrl).toBe('/v1/users?limit=1000');
  });

  it('커서를 그대로 전달하고, 마지막 페이지면 null을 돌려준다', async () => {
    respond(200, { users: [], nextCursor: null });

    await expect(client.findUsers('a+b')).resolves.toEqual({
      userIds: [],
      nextCursor: null,
    });
    expect(requestedUrl).toBe('/v1/users?limit=1000&cursor=a%2Bb');
  });

  it('10초 안에 응답이 없으면 실패한다', async () => {
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(AbortSignal.abort(new Error('시간 초과')));

    await expect(client.findUsers(null)).rejects.toThrow('시간 초과');
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it('성공이 아닌 응답은 상태 코드와 함께 실패한다', async () => {
    respond(503, { code: 'UNAVAILABLE' });

    await expect(client.findUsers(null)).rejects.toThrow('HTTP 503');
  });

  it.each([
    ['nextCursor 없음', { users: [{ id: 'u_1' }] }],
    ['users 없음', { nextCursor: null }],
    ['ID 없음', { users: [{ name: '이름' }], nextCursor: null }],
    ['ID가 숫자', { users: [{ id: 1 }], nextCursor: null }],
    ['사용자가 null', { users: [null], nextCursor: null }],
    ['배열', []],
    ['null', null],
  ])('응답 형식이 다르면 실패한다: %s', async (_, body) => {
    respond(200, body);

    await expect(client.findUsers(null)).rejects.toThrow('응답 형식');
  });

  describe('발송 내역 조회', () => {
    const find = () => client.findSentMessages('alarm-1', 'u_1');

    it('발송할 때와 같은 clientRef로 조회한다', async () => {
      respond(200, {
        messages: [
          {
            messageId: 'm_1',
            recipientId: 'u_1',
            sentAt: '2027-01-02T00:00:00Z',
          },
        ],
      });

      await expect(find()).resolves.toMatchObject([
        { messageId: 'm_1', sentAt: new Date('2027-01-02T00:00:00Z') },
      ]);
      expect(requestedUrl).toBe('/v1/messages?clientRef=alarm-1%3Au_1');
    });

    it('내역이 없으면 빈 목록을 돌려준다', async () => {
      respond(200, { messages: [] });

      await expect(find()).resolves.toEqual([]);
    });

    // 내역 없음으로 처리하면 중복 발송되는 응답
    it.each([
      [404, { messages: [] }, 'HTTP 404'],
      [503, { messages: [] }, 'HTTP 503'],
      [200, {}, '응답 형식'],
      [200, [], '응답 형식'],
      [200, null, '응답 형식'],
      [200, { messages: null }, '응답 형식'],
      [200, { messages: [null] }, '응답 형식'],
      [200, { messages: [{ sentAt: '2027-01-02T00:00:00Z' }] }, '응답 형식'],
      [200, { messages: [{ messageId: 'm_1' }] }, '응답 형식'],
      [200, { messages: [{ messageId: 'm_1', sentAt: 'x' }] }, '응답 형식'],
    ])(
      '%i %j 응답은 내역 없음이 아닌 실패로 본다',
      async (status, body, message) => {
        respond(status, body);

        await expect(find()).rejects.toThrow(message);
      },
    );
  });

  describe('메시지 발송', () => {
    const message = { alarmId: 'alarm-1', userId: 'u_1', body: '본문' };

    it('재시도해도 같은 clientRef로 발송한다', async () => {
      const received: unknown[] = [];
      handle = async (req, res) => {
        received.push(await json(req));
        res.writeHead(202).end('{"messageId":"m_1"}');
      };

      await expect(client.send(message)).resolves.toEqual({
        type: 'SENT',
        messageId: 'm_1',
      });
      await client.send(message);

      const expected = {
        alarmId: 'alarm-1',
        recipientId: 'u_1',
        body: '본문',
        clientRef: 'alarm-1:u_1',
      };
      expect(received).toEqual([expected, expected]);
    });

    it.each([
      [400, { code: 'RECIPIENT_BLOCKED' }, 'REJECTED', 'RECIPIENT_BLOCKED'],
      [404, {}, 'REJECTED', 'HTTP_404'],
      [500, { code: 'INTERNAL_ERROR' }, 'SERVER_ERROR', 'INTERNAL_ERROR'],
      [503, null, 'SERVER_ERROR', 'HTTP_503'],
      // 발송 여부를 알 수 없는 응답
      [502, null, 'UNKNOWN', 'HTTP_502'],
      [504, null, 'UNKNOWN', 'HTTP_504'],
      [202, {}, 'UNKNOWN', 'HTTP_202'],
      [200, { messageId: 'm_1' }, 'UNKNOWN', 'HTTP_200'],
    ])('%i %j 응답은 %s', async (status, body, type, errorCode) => {
      respond(status, body);

      await expect(client.send(message)).resolves.toEqual({ type, errorCode });
    });

    it.each([
      [{ 'retry-after': '3' }, 3],
      [{}, 1],
      [{ 'retry-after': 'abc' }, 1],
    ])('429 응답은 %j만큼 기다린다', async (headers, retryAfterSeconds) => {
      respond(429, { code: 'RATE_LIMITED' }, headers);

      await expect(client.send(message)).resolves.toEqual({
        type: 'RATE_LIMITED',
        retryAfterSeconds,
      });
    });

    it('응답이 없으면 실패가 아닌 UNKNOWN으로 본다', async () => {
      const limit = AbortSignal.timeout(50);
      const timeout = jest
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValueOnce(limit);
      handle = () => undefined;

      await expect(client.send(message)).resolves.toEqual({
        type: 'UNKNOWN',
        errorCode: 'TimeoutError',
      });
      expect(timeout).toHaveBeenLastCalledWith(10_000);
    });

    it('요청을 보낸 뒤 연결이 끊기면 UNKNOWN으로 본다', async () => {
      handle = (req) => req.socket.destroy();

      await expect(client.send(message)).resolves.toMatchObject({
        type: 'UNKNOWN',
      });
    });

    it('연결하지 못하면 발송되지 않은 것으로 본다', async () => {
      const closed = createServer().listen(0);
      const { port } = closed.address() as AddressInfo;
      await new Promise((resolve) => closed.close(resolve));
      const sendTo = (url: string) =>
        new MessagingClient(new ConfigService({ MESSAGING_API_URL: url })).send(
          message,
        );

      await expect(sendTo(`http://127.0.0.1:${port}`)).resolves.toEqual({
        type: 'NOT_CONNECTED',
        errorCode: 'ECONNREFUSED',
      });
      await expect(sendTo('http://unknown.invalid')).resolves.toEqual({
        type: 'NOT_CONNECTED',
        errorCode: 'ENOTFOUND',
      });
    });
  });
});
