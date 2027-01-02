// 운영 주소가 설정된 환경에서 실행해도 연결하지 않도록 항상 덮어씀
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://alarm:alarm@localhost:15432/alarm';
process.env.MESSAGING_API_URL = 'http://unused';
