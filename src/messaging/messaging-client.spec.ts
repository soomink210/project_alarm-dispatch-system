import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { MessagingClient } from './messaging-client';

describe('MessagingClient', () => {
  let server: Server;
  let client: MessagingClient;
  let requestedUrl: string | undefined;
  let reply: { status: number; body: string };

  beforeAll(async () => {
    server = createServer((req, res) => {
      requestedUrl = req.url;
      res.writeHead(reply.status).end(reply.body);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    client = new MessagingClient(
      new ConfigService({ MESSAGING_API_URL: `http://127.0.0.1:${port}` }),
    );
  });

  afterAll(() => server.close());

  const respond = (status: number, body: unknown) => {
    reply = { status, body: JSON.stringify(body) };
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
});
