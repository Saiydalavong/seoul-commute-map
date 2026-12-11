import { searchPlaces } from "@/lib/providers";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q")?.trim();
  if (!q) return Response.json({ places: [] });
  try {
    return Response.json({ places: await searchPlaces(q) });
  } catch (e) {
    return Response.json({ places: [], error: String(e) }, { status: 502 });
  }
}
