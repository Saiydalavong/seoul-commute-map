# Seoul Commute Home Finder

Pick your workplace in Seoul, a maximum travel time (5–60 min) and a way to commute (car, motorbike, transit, walk).
The map shades the area you can reach and lists the homes inside it: **housing type, how many, recent sale / jeonse / monthly
rent prices**, and the **commute from each home by every mode**. Click a home for exact times.

Inspired by [DooDeeDee](https://commute-housing-finder.vercel.app/landing) (Bangkok).

## Where the data comes from

| Feature | Source | Key |
|---|---|---|
| Map of Seoul | Kakao Maps JavaScript SDK | `NEXT_PUBLIC_KAKAO_JS_KEY` |
| Workplace search | Kakao Local keyword + address search (optional NAVER Local Search; free Photon fallback) | `KAKAO_REST_API_KEY` |
| Reachable area: car, motorbike, walk | [Valhalla](https://github.com/valhalla/valhalla) on OpenStreetMap (public server) | none |
| Reachable area: transit | ODsay trip times probed in 8 directions (NAVER has no transit API) | `ODSAY_API_KEY` |
| Exact drive time | Valhalla (free-flow); optional NCP Directions 5 with live traffic (paid) | none / `NCP_MAP_KEY_ID/KEY` |
| Exact transit time and lines | ODsay `searchPubTransPathT` | `ODSAY_API_KEY` |
| Homes, type, prices | MOLIT real transaction prices (data.go.kr): apartment, villa/row house (연립·다세대), officetel; sale + jeonse/monthly | `DATA_GO_KR_KEY` |
| Placing homes on the map | Kakao Local address search of 법정동 + 지번 | `KAKAO_REST_API_KEY` |

Without a data.go.kr key the app still runs and shows named apartment complexes from OpenStreetMap (no prices).

## Getting the keys

1. **Kakao Developers** (developers.kakao.com, free, no card) → *내 애플리케이션* → add an app. Under *제품 설정 → 카카오맵*
   turn the map on. Under *플랫폼 → Web* add `http://localhost:3000` and your Vercel URL as site domains.
   From *앱 키* copy the **JavaScript key** (`NEXT_PUBLIC_KAKAO_JS_KEY`) and the **REST API key** (`KAKAO_REST_API_KEY`).
2. Optional: **NAVER Developers** (developers.naver.com) Search API as an extra place search, and **NAVER Cloud Platform**
   Maps with Directions 5 (paid) for car times with live traffic.
3. **ODsay LAB** (lab.odsay.com) → create a **Server** key. ODsay checks the caller's IP; on Vercel the IP changes, so
   either allow all IPs if your plan offers it or run the API behind a fixed-IP server.
4. **data.go.kr** → apply (usually auto-approved) for these 6 APIs, then use the *일반 인증키* (Encoding or Decoding both work):
   국토교통부_아파트 매매 실거래가 자료, 아파트 전월세 실거래가 자료, 연립다세대 매매 실거래가 자료,
   연립다세대 전월세 실거래가 자료, 오피스텔 매매 실거래가 자료, 오피스텔 전월세 실거래가 자료.

## Run it

```bash
cp .env.example .env.local   # fill in the keys
npm install
npm run dev                  # http://localhost:3000
npm test                     # offline smoke test with mocked APIs
```

Deploy: import the repo in Vercel and paste the same variables under *Settings → Environment Variables*.

## How it works

- `POST /api/explore` builds the reachable area for the chosen mode, finds which Seoul districts (gu) it covers, loads
  the last 2 months of transactions for those districts, groups them into buildings, places them with Kakao address search,
  keeps the ones inside the area and estimates the commute by every mode for each (Valhalla time bands for
  car/motorbike/walk, the ODsay probe for transit).
- `GET /api/commute?home=lat,lng&work=lat,lng` gets exact times by every mode for one home.
- `GET /api/search?q=` finds a workplace.

## Limits (v1)

- Car, motorbike and walk areas are free-flow estimates (no traffic). Exact car times include traffic only if the optional NCP keys are set.
- The transit area is approximate (8 directions). It costs 24 ODsay calls per search; ODsay's free Basic plan allows only 30 calls a day.
- Prices cover Seoul's 25 districts only (no Gyeonggi/Incheon yet), up to the 12 districts closest to your workplace.
- Single-family houses (단독·다가구) are not included yet.

## Next ideas

Neighborhood layers like DooDeeDee: subway lines, schools and shops (NAVER Local Search), air quality (Seoul open data),
flood risk, and a more accurate transit area from Seoul GTFS.
