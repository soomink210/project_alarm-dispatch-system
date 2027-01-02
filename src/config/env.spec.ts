import { ApiEnv, DatabaseEnv, validateEnv, WorkerEnv } from './env';

const database = {
  DATABASE_URL: 'postgresql://user:secret@localhost:5432/alarm',
};
const worker = { ...database, MESSAGING_API_URL: 'http://localhost:4000' };

describe('validateEnv', () => {
  it.each([DatabaseEnv, ApiEnv, WorkerEnv])(
    '%p은 DATABASE_URL이 없으면 실패한다',
    (type) => {
      const env = { ...worker, DATABASE_URL: undefined };
      expect(() => validateEnv(type, env)).toThrow('DATABASE_URL');
    },
  );

  it('에러 메시지에 입력값을 노출하지 않는다', () => {
    const wrong = { DATABASE_URL: 'mysql://user:secret@localhost/alarm' };
    const validate = () => validateEnv(DatabaseEnv, wrong);

    expect(validate).toThrow('DATABASE_URL');
    expect(validate).not.toThrow('secret');
  });

  describe('api', () => {
    it('발송 설정이 잘못돼도 통과한다', () => {
      const env = {
        ...database,
        MESSAGING_API_URL: '',
        MESSAGES_PER_SECOND: '0',
      };
      expect(() => validateEnv(ApiEnv, env)).not.toThrow();
    });

    it('PORT는 숫자로 바꾸고, 없으면 3000을 쓴다', () => {
      const env = { ...database, PORT: '4100' };

      expect(validateEnv(ApiEnv, env).PORT).toBe(4100);
      expect(validateEnv(ApiEnv, database).PORT).toBe(3000);
    });

    it.each(['abc', '0', '70000', ''])('PORT가 "%s"이면 실패한다', (PORT) => {
      const env = { ...database, PORT };
      expect(() => validateEnv(ApiEnv, env)).toThrow('PORT');
    });
  });

  describe('worker', () => {
    it('MESSAGING_API_URL이 없으면 실패한다', () => {
      expect(() => validateEnv(WorkerEnv, database)).toThrow(
        'MESSAGING_API_URL',
      );
    });

    it('초당 발송량은 숫자로 바꾸고, 없으면 48을 쓴다', () => {
      const env = { ...worker, MESSAGES_PER_SECOND: '100' };

      expect(validateEnv(WorkerEnv, env).MESSAGES_PER_SECOND).toBe(100);
      expect(validateEnv(WorkerEnv, worker).MESSAGES_PER_SECOND).toBe(48);
    });

    it.each(['0', 'abc', ''])(
      '초당 발송량이 "%s"이면 실패한다',
      (MESSAGES_PER_SECOND) => {
        const env = { ...worker, MESSAGES_PER_SECOND };
        expect(() => validateEnv(WorkerEnv, env)).toThrow(
          'MESSAGES_PER_SECOND',
        );
      },
    );
  });
});
