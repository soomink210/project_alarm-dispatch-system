import { validateEnv } from './env';

const DATABASE_URL = 'postgresql://user:secret@localhost:5432/alarm';

describe('validateEnv', () => {
  it('PORT를 숫자로 바꾼다', () => {
    expect(validateEnv({ DATABASE_URL, PORT: '4100' }).PORT).toBe(4100);
  });

  it('PORT가 없으면 3000을 쓴다', () => {
    expect(validateEnv({ DATABASE_URL }).PORT).toBe(3000);
  });

  it.each(['abc', '0', '70000', ''])('PORT가 "%s"이면 실패한다', (PORT) => {
    expect(() => validateEnv({ DATABASE_URL, PORT })).toThrow('PORT');
  });

  it('DATABASE_URL이 없으면 실패한다', () => {
    expect(() => validateEnv({})).toThrow('DATABASE_URL');
  });

  it('에러 메시지에 입력값을 노출하지 않는다', () => {
    const wrong = 'mysql://user:secret@localhost/alarm';
    const validate = () => validateEnv({ DATABASE_URL: wrong });

    expect(validate).toThrow('DATABASE_URL');
    expect(validate).not.toThrow('secret');
  });
});
