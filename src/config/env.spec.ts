import { validateEnv } from './env';

const required = {
  DATABASE_URL: 'postgresql://user:secret@localhost:5432/alarm',
  MESSAGING_API_URL: 'http://localhost:4000',
};

describe('validateEnv', () => {
  it('PORT를 숫자로 바꾼다', () => {
    expect(validateEnv({ ...required, PORT: '4100' }).PORT).toBe(4100);
  });

  it('PORT가 없으면 3000을 쓴다', () => {
    expect(validateEnv(required).PORT).toBe(3000);
  });

  it.each(['abc', '0', '70000', ''])('PORT가 "%s"이면 실패한다', (PORT) => {
    expect(() => validateEnv({ ...required, PORT })).toThrow('PORT');
  });

  it('초당 발송량은 숫자로 바꾸고, 없으면 48을 쓴다', () => {
    const env = { ...required, MESSAGES_PER_SECOND: '100' };

    expect(validateEnv(env).MESSAGES_PER_SECOND).toBe(100);
    expect(validateEnv(required).MESSAGES_PER_SECOND).toBe(48);
  });

  it.each(['0', 'abc', ''])(
    '초당 발송량이 "%s"이면 실패한다',
    (MESSAGES_PER_SECOND) => {
      const env = { ...required, MESSAGES_PER_SECOND };
      expect(() => validateEnv(env)).toThrow('MESSAGES_PER_SECOND');
    },
  );

  it.each(['DATABASE_URL', 'MESSAGING_API_URL'])(
    '%s이 없으면 실패한다',
    (name) => {
      const env = { ...required, [name]: undefined };
      expect(() => validateEnv(env)).toThrow(name);
    },
  );

  it('에러 메시지에 입력값을 노출하지 않는다', () => {
    const wrong = 'mysql://user:secret@localhost/alarm';
    const validate = () => validateEnv({ ...required, DATABASE_URL: wrong });

    expect(validate).toThrow('DATABASE_URL');
    expect(validate).not.toThrow('secret');
  });
});
