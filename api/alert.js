// 서버 알림 중계 — 자세한 건 `api/_relay.js`.
// `https://onecue-lac.vercel.app/api/alert` 를 브라우저로 열면 `{"on":true}` 가 떠야 한다
// (Vercel 환경변수 `DUEL_ALERT_URL` 이 들어 있다는 뜻. 주소는 안 보인다)
import { makeRelay } from './_relay.js';

const relay = makeRelay({ url: process.env.DUEL_ALERT_URL });

export function GET(request){ return relay.GET(request); }
export function POST(request){ return relay.POST(request); }
