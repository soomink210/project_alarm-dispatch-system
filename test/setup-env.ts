// 모듈을 불러올 때 환경변수를 검증하므로 테스트용 값을 먼저 설정
process.env.DATABASE_URL ??= 'postgresql://user:pw@localhost:5432/alarm';
