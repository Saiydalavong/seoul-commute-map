// Seoul's 25 districts (gu): 5-digit legal-dong code used by the MOLIT transaction APIs, and an approximate centre.
export const SEOUL_GU = [
  { code: "11110", ko: "종로구", en: "Jongno", lat: 37.5735, lng: 126.979 },
  { code: "11140", ko: "중구", en: "Jung", lat: 37.5641, lng: 126.9979 },
  { code: "11170", ko: "용산구", en: "Yongsan", lat: 37.5326, lng: 126.9905 },
  { code: "11200", ko: "성동구", en: "Seongdong", lat: 37.5506, lng: 127.0409 },
  { code: "11215", ko: "광진구", en: "Gwangjin", lat: 37.5385, lng: 127.0823 },
  { code: "11230", ko: "동대문구", en: "Dongdaemun", lat: 37.5744, lng: 127.04 },
  { code: "11260", ko: "중랑구", en: "Jungnang", lat: 37.6063, lng: 127.0925 },
  { code: "11290", ko: "성북구", en: "Seongbuk", lat: 37.5894, lng: 127.0167 },
  { code: "11305", ko: "강북구", en: "Gangbuk", lat: 37.6396, lng: 127.0257 },
  { code: "11320", ko: "도봉구", en: "Dobong", lat: 37.6688, lng: 127.0471 },
  { code: "11350", ko: "노원구", en: "Nowon", lat: 37.6542, lng: 127.0568 },
  { code: "11380", ko: "은평구", en: "Eunpyeong", lat: 37.6027, lng: 126.9291 },
  { code: "11410", ko: "서대문구", en: "Seodaemun", lat: 37.5791, lng: 126.9368 },
  { code: "11440", ko: "마포구", en: "Mapo", lat: 37.5663, lng: 126.9019 },
  { code: "11470", ko: "양천구", en: "Yangcheon", lat: 37.517, lng: 126.8664 },
  { code: "11500", ko: "강서구", en: "Gangseo", lat: 37.5509, lng: 126.8495 },
  { code: "11530", ko: "구로구", en: "Guro", lat: 37.4954, lng: 126.8874 },
  { code: "11545", ko: "금천구", en: "Geumcheon", lat: 37.4569, lng: 126.8955 },
  { code: "11560", ko: "영등포구", en: "Yeongdeungpo", lat: 37.5264, lng: 126.8962 },
  { code: "11590", ko: "동작구", en: "Dongjak", lat: 37.5124, lng: 126.9393 },
  { code: "11620", ko: "관악구", en: "Gwanak", lat: 37.4784, lng: 126.9516 },
  { code: "11650", ko: "서초구", en: "Seocho", lat: 37.4837, lng: 127.0324 },
  { code: "11680", ko: "강남구", en: "Gangnam", lat: 37.5172, lng: 127.0473 },
  { code: "11710", ko: "송파구", en: "Songpa", lat: 37.5145, lng: 127.1059 },
  { code: "11740", ko: "강동구", en: "Gangdong", lat: 37.5301, lng: 127.1238 },
] as const;

export type Gu = (typeof SEOUL_GU)[number];

export function nearestGu(lat: number, lng: number): Gu {
  let best: Gu = SEOUL_GU[0];
  let bestD = Infinity;
  for (const g of SEOUL_GU) {
    const d = (g.lat - lat) ** 2 + ((g.lng - lng) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) {
      bestD = d;
      best = g;
    }
  }
  return best;
}

/** Rough check that a point is in/near Seoul (the transaction data here covers Seoul only). */
export const nearSeoul = (lat: number, lng: number) => lat > 37.42 && lat < 37.71 && lng > 126.76 && lng < 127.19;
