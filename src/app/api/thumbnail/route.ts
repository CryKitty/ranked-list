import { NextRequest, NextResponse } from "next/server";

// Thumbnail lookup for the Thumbnail Scraper: given a card title, ask a few
// keyless public sources for artwork and return candidate image URLs in
// preference order. The client shows them for review; nothing is applied
// without the user's say-so, and applying just sets the card's imageUrl —
// the existing artwork pipeline then localizes the remote file on sync.

type ThumbnailCandidate = {
  url: string;
  source: string;
};

type ScoredCandidate = ThumbnailCandidate & {
  // How well the source's own title matched the query: 2 = exact title,
  // 1 = title contains / is contained by the query, 0 = loose search hit.
  // A mythology article's vase photo can outrank the actual game's box art
  // in raw search order, so exact matches get proposed first.
  match: 0 | 1 | 2;
  // Wikipedia's exact-title article is sometimes the wrong subject entirely
  // ("Dune" is the landform article). Its Wikidata short description gives
  // it away; demote those below same-tier media candidates.
  wrongDomain?: boolean;
};

const WRONG_DOMAIN_PATTERN =
  /\b(hill|river|lake|mountain|volcano|glacier|island|peninsula|valley|desert|species|genus|village|town|commune|municipality|asteroid|crater|protein|enzyme|chemical|railway station|footballer|cricketer|politician)\b/i;
const MEDIA_DOMAIN_PATTERN = /\b(film|novel|video game|television|album|song|series|manga|anime|book|comics|soundtrack)\b/i;

function sourcePriority(source: string) {
  if (source === "Steam") return 0;
  if (source.startsWith("Apple")) return 1;
  return 2;
}

function titleMatch(query: string, candidateTitle: string | undefined): 0 | 1 | 2 {
  if (!candidateTitle) {
    return 0;
  }

  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/\s*\((video game|film|novel|tv series|television series|series|album|song|disambiguation)[^)]*\)\s*/gi, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const q = normalize(query);
  const t = normalize(candidateTitle);

  if (!q || !t) {
    return 0;
  }
  if (q === t) {
    return 2;
  }
  if (t.includes(q) || q.includes(t)) {
    return 1;
  }
  return 0;
}

const FETCH_HEADERS = {
  Accept: "application/json",
  "User-Agent": "Sorta Thumbnail Scraper (personal ranking board)",
};

async function fetchJson(url: string) {
  const response = await fetch(url, {
    headers: FETCH_HEADERS,
    signal: AbortSignal.timeout(7000),
    next: { revalidate: 60 * 60 * 24 * 7 },
  });

  if (!response.ok) {
    return null;
  }

  return (await response.json()) as unknown;
}

function looksLikeArtwork(url: string) {
  const lower = url.toLowerCase();
  const fileName = lower.split("/").pop() ?? "";

  if (!/\.(jpe?g|png|webp)([?#].*)?$/.test(lower)) {
    return false;
  }

  // Lead images that are actually logos, maps, flags, or screenshots of
  // text make poor card art.
  return !/(logo|icon|map|flag|coa|coat.of.arms|poster.svg)/.test(fileName);
}

async function wikipediaCandidates(query: string): Promise<ScoredCandidate[]> {
  try {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      generator: "search",
      gsrsearch: query,
      gsrnamespace: "0",
      gsrlimit: "4",
      prop: "pageimages|pageprops",
      piprop: "original",
    });
    const data = (await fetchJson(`https://en.wikipedia.org/w/api.php?${params}`)) as {
      query?: { pages?: Record<string, { index?: number; title?: string; pageprops?: { disambiguation?: string; page_image?: string; "wikibase-shortdesc"?: string }; original?: { source?: string; width?: number } }> };
    } | null;
    const pages = Object.values(data?.query?.pages ?? {})
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    return pages
      .flatMap((page) => {
        // Disambiguation pages carry a random namesake's photo.
        if (page.pageprops && "disambiguation" in page.pageprops) {
          return [];
        }

        const shortdesc = page.pageprops?.["wikibase-shortdesc"] ?? "";
        const wrongDomain =
          WRONG_DOMAIN_PATTERN.test(shortdesc) && !MEDIA_DOMAIN_PATTERN.test(shortdesc);
        const match = titleMatch(query, page.title);
        const source = page.original?.source;

        if (source && (page.original?.width ?? 0) >= 250 && looksLikeArtwork(source)) {
          return [{ url: source.split("?")[0], source: "Wikipedia", match, wrongDomain }];
        }

        // Posters and other non-free lead images have no free "original",
        // but Wikipedia serves them through Special:FilePath — this is
        // where most movie posters come from.
        const pageImage = page.pageprops?.page_image;
        if (pageImage && /\.(jpe?g|png|webp)$/i.test(pageImage) && !/logo/i.test(pageImage)) {
          return [{
            url: `https://en.wikipedia.org/wiki/Special:FilePath/${encodeURIComponent(pageImage)}?width=800`,
            source: "Wikipedia",
            match,
            wrongDomain,
          }];
        }

        return [];
      })
      .slice(0, 3);
  } catch {
    return [];
  }
}

async function itunesCandidates(query: string): Promise<ScoredCandidate[]> {
  const mediaKinds = ["movie", "tvShow"] as const;

  const results = await Promise.all(
    mediaKinds.map(async (media) => {
      try {
        const params = new URLSearchParams({ term: query, media, limit: "2" });
        const data = (await fetchJson(`https://itunes.apple.com/search?${params}`)) as {
          results?: Array<{ artworkUrl100?: string; trackName?: string; collectionName?: string }>;
        } | null;

        return (data?.results ?? []).flatMap((result) => {
          if (!result.artworkUrl100) {
            return [];
          }
          return [
            {
              url: result.artworkUrl100.replace("100x100bb.jpg", "600x600bb.jpg"),
              source: media === "movie" ? "Apple Movies" : "Apple TV",
              match: titleMatch(query, result.trackName ?? result.collectionName),
            },
          ];
        });
      } catch {
        return [] as ScoredCandidate[];
      }
    }),
  );

  return results.flat().slice(0, 2);
}

async function steamCandidates(query: string): Promise<ScoredCandidate[]> {
  try {
    const params = new URLSearchParams({ term: query, l: "en", cc: "US" });
    const data = (await fetchJson(`https://store.steampowered.com/api/storesearch/?${params}`)) as {
      items?: Array<{ id?: number; name?: string }>;
    } | null;
    const queryLower = query.toLowerCase();
    const items = (data?.items ?? [])
      .filter((item) => typeof item.id === "number")
      // Steam's search is loose; keep only plausible title matches.
      .filter((item) => {
        const name = (item.name ?? "").toLowerCase();
        return name.length > 0 && (queryLower.includes(name) || name.includes(queryLower.split(" ").slice(0, 2).join(" ")));
      })
      .slice(0, 2);

    return items.map((item) => ({
      url: `https://cdn.cloudflare.steamstatic.com/steam/apps/${item.id}/header.jpg`,
      source: "Steam",
      match: titleMatch(query, item.name),
    }));
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q")?.trim();

  if (!query) {
    return NextResponse.json({ error: "Missing q parameter." }, { status: 400 });
  }

  const [wikipedia, itunes, steam] = await Promise.all([
    wikipediaCandidates(query),
    itunesCandidates(query),
    steamCandidates(query),
  ]);

  const seen = new Set<string>();
  const candidates = [...wikipedia, ...itunes, ...steam]
    .filter((candidate) => {
      if (seen.has(candidate.url)) {
        return false;
      }
      seen.add(candidate.url);
      return true;
    })
    // Exact title matches first, then partial matches, then the rest.
    // Within a tier, purpose-built artwork sources (Steam, Apple) beat
    // Wikipedia: the "Hades" article is about the god, vase photo and all,
    // and it ties the game's exact title match.
    .sort(
      (a, b) =>
        b.match - a.match ||
        Number(a.wrongDomain ?? false) - Number(b.wrongDomain ?? false) ||
        sourcePriority(a.source) - sourcePriority(b.source),
    )
    .slice(0, 4)
    .map(({ url, source }) => ({ url, source }));

  return NextResponse.json(
    { candidates },
    {
      headers: {
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      },
    },
  );
}
