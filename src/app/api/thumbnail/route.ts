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
  title?: string;
  // The query names a specific version — a remake, a subtitle, a numbered
  // sequel — and this candidate's title shares none of those distinguishing
  // tokens, so it is most likely art for a different entry in the series
  // (the original KOTOR's art for the KOTOR Remake card). Suspects sink
  // below every clean candidate.
  suspect?: boolean;
};

const QUALIFIER_WORDS = new Set([
  "remake",
  "remaster",
  "remastered",
  "reboot",
  "reimagining",
  "definitive",
  "anniversary",
  "collection",
  "edition",
]);

function tokenize(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

// The tokens that distinguish THIS entry from its franchise siblings: any
// qualifier word in the title, any token containing a digit (C2135,
// BioShock 2), and the subtitle tokens after a colon that don't already
// appear in the base title (Memento Mori in "Bioshock: Memento Mori").
function distinguishingTokens(query: string) {
  const tokens = tokenize(query);
  const result = new Set<string>();

  for (const token of tokens) {
    if (QUALIFIER_WORDS.has(token) || /\d/.test(token)) {
      result.add(token);
    }
  }

  const colonIndex = query.indexOf(":");
  if (colonIndex >= 0) {
    const baseTokens = new Set(tokenize(query.slice(0, colonIndex)));
    const stopwords = new Set(["the", "of", "a", "an", "and"]);
    for (const token of tokenize(query.slice(colonIndex + 1))) {
      if (!baseTokens.has(token) && !stopwords.has(token) && token.length >= 3) {
        result.add(token);
      }
    }
  }

  return result;
}

const EVENT_TITLE_PATTERN =
  /\b(game awards|summer game fest|nintendo direct|state of play|xbox showcase|playstation showcase|the game awards)\b/i;

function isSuspect(query: string, candidateTitle: string | undefined, distinguishing: Set<string>) {
  if (!candidateTitle) {
    return false;
  }

  // Art OF the announcement event (the Game Awards key art keeps showing
  // up for games revealed there) is never art OF the game.
  if (EVENT_TITLE_PATTERN.test(candidateTitle) && !EVENT_TITLE_PATTERN.test(query)) {
    return true;
  }

  if (distinguishing.size === 0) {
    return false;
  }

  const candidateTokens = new Set(tokenize(candidateTitle));
  for (const token of distinguishing) {
    if (candidateTokens.has(token)) {
      return false;
    }
  }
  return true;
}

const WRONG_DOMAIN_PATTERN =
  /\b(hill|river|lake|mountain|volcano|glacier|island|peninsula|valley|desert|species|genus|village|town|commune|municipality|asteroid|crater|protein|enzyme|chemical|railway station|footballer|cricketer|politician)\b/i;
const MEDIA_DOMAIN_PATTERN = /\b(film|novel|video game|television|album|song|series|manga|anime|book|comics|soundtrack)\b/i;

function sourcePriority(source: string) {
  if (source === "Steam") return 0;
  if (source.startsWith("Apple")) return 1;
  if (source === "Web") return 2;
  return 3;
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
          return [{ url: source.split("?")[0], source: "Wikipedia", match, wrongDomain, title: page.title }];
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
            title: page.title,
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
              title: result.trackName ?? result.collectionName,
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

    return items.flatMap((item) => [
      {
        url: `https://cdn.cloudflare.steamstatic.com/steam/apps/${item.id}/header.jpg`,
        source: "Steam",
        match: titleMatch(query, item.name),
        title: item.name,
      },
      {
        url: `https://cdn.cloudflare.steamstatic.com/steam/apps/${item.id}/library_600x900.jpg`,
        source: "Steam",
        match: titleMatch(query, item.name),
        title: item.name,
      },
    ]);
  } catch {
    return [];
  }
}

// Bing Images is the one source that sees brand-new announcements: its
// index carries the press key art (official CDN, IGN, RPG Site) within
// hours. The results page embeds each result's metadata as an
// entity-encoded JSON blob in an "iusc" anchor's m attribute. The title
// must be quoted and bare — unquoted multi-word queries fall apart
// there, and extra terms like "wallpaper" collapse it to junk.
const JUNK_IMAGE_HOSTS = [
  "pngall.com",
  "freepik.com",
  "pngtree.com",
  "rawpixel.com",
  "clipart",
  "freeiconspng.com",
  "freepnglogos.com",
  "pngimg.com",
  "pixabay.com",
];

async function webImageCandidates(query: string): Promise<ScoredCandidate[]> {
  try {
    // Two query forms, unioned: the quoted bare title is the reliable
    // form, but Bing's result set varies per request and the quoted
    // pass alone sometimes misses the announcement coverage entirely
    // (the "Bioshock Remake" card's remake art only surfaced in the
    // unquoted pass). The unquoted form's first-word junk sinks on
    // title match in the shared ranking.
    const fetchForm = async (form: string) => {
      try {
        const response = await fetch(
          `https://www.bing.com/images/search?q=${encodeURIComponent(form)}`,
          {
            headers: {
              Accept: "text/html,application/xhtml+xml",
              "Accept-Language": "en-US,en;q=0.9",
              "User-Agent":
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
            },
            signal: AbortSignal.timeout(9000),
          },
        );
        return response.ok ? await response.text() : "";
      } catch {
        return "";
      }
    };

    const [quotedHtml, plainHtml] = await Promise.all([fetchForm(`"${query}"`), fetchForm(query)]);
    const pageHtml = `${quotedHtml}\n${plainHtml}`;

    if (!pageHtml.trim()) {
      return [];
    }

    const results: ScoredCandidate[] = [];
    const seenUrls = new Set<string>();
    const attrPattern = /class="iusc"[^>]*?\sm="([^"]+)"/g;
    let attrMatch: RegExpExecArray | null;

    while ((attrMatch = attrPattern.exec(pageHtml)) !== null && results.length < 16) {
      try {
        const decoded = attrMatch[1]
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, "&");
        const meta = JSON.parse(decoded) as { murl?: string; t?: string };
        const url = meta.murl ?? "";

        if (!/\.(jpe?g|png|webp)([?#].*)?$/i.test(url)) {
          continue;
        }
        if (JUNK_IMAGE_HOSTS.some((host) => url.toLowerCase().includes(host))) {
          continue;
        }
        if (seenUrls.has(url)) {
          continue;
        }
        seenUrls.add(url);

        results.push({
          url,
          source: "Web",
          match: titleMatch(query, meta.t),
          title: meta.t,
        });
      } catch {
        // One malformed blob shouldn't sink the rest.
      }
    }

    return results;
  } catch {
    return [];
  }
}

// A candidate that 404s or refuses the fetch is worse than no candidate:
// it renders as a broken-image chip and, as the default pick, a card with
// a dead URL. Announced-but-unreleased games are the common case — the
// KOTOR Remake has a Steam page but no capsule art at all yet. Validate
// before returning; the artwork proxy fetches the same way, so a URL that
// passes here will load there too.
async function isLiveImage(url: string) {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "Sorta Thumbnail Scraper (personal ranking board)" },
      signal: AbortSignal.timeout(4500),
      redirect: "follow",
    });
    const contentType = response.headers.get("content-type") ?? "";
    // Drain nothing: cancel the body right away, headers are enough.
    void response.body?.cancel().catch(() => undefined);
    return response.ok && contentType.startsWith("image/");
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q")?.trim();

  if (!query) {
    return NextResponse.json({ error: "Missing q parameter." }, { status: 400 });
  }

  // The series helps encyclopedia/store searches disambiguate, but it
  // poisons the exact-title web search (and Steam's), so only the
  // tolerant sources get the extra context.
  const series = request.nextUrl.searchParams.get("series")?.trim();
  const contextQuery =
    series && !query.toLowerCase().includes(series.toLowerCase()) ? `${query} ${series}` : query;

  const [wikipedia, itunes, steam, web] = await Promise.all([
    wikipediaCandidates(contextQuery),
    itunesCandidates(contextQuery),
    steamCandidates(query),
    webImageCandidates(query),
  ]);

  const distinguishing = distinguishingTokens(query);
  const seen = new Set<string>();
  const candidates = [...wikipedia, ...itunes, ...steam, ...web]
    .map((candidate) => ({
      ...candidate,
      suspect: isSuspect(query, candidate.title, distinguishing),
    }))
    .filter((candidate) => {
      if (seen.has(candidate.url)) {
        return false;
      }
      seen.add(candidate.url);
      return true;
    })
    // Exact title matches first, then partial matches, then the rest.
    // Candidates missing the query's distinguishing tokens (remake,
    // subtitle, number) sink below every clean candidate — they are
    // almost always a sibling entry's art. Within a tier, purpose-built
    // artwork sources (Steam, Apple) beat Wikipedia: the "Hades" article
    // is about the god, vase photo and all, and it ties the game's exact
    // title match.
    .sort(
      (a, b) =>
        // Identity before relevance: a candidate that fails the
        // distinguishing-token check is the wrong entry's art no matter
        // how strongly its title otherwise matches (the original
        // BioShock's cover out-matches remake-announcement coverage for
        // a "Bioshock Remake" card, and it is still the wrong art).
        Number(a.suspect ?? false) - Number(b.suspect ?? false) ||
        b.match - a.match ||
        Number(a.wrongDomain ?? false) - Number(b.wrongDomain ?? false) ||
        sourcePriority(a.source) - sourcePriority(b.source),
    )
    .slice(0, 8);

  const liveFlags = await Promise.all(candidates.map((candidate) => isLiveImage(candidate.url)));
  const liveCandidates = candidates
    .filter((_, index) => liveFlags[index])
    .slice(0, 5)
    .map(({ url, source }) => ({ url, source }));

  return NextResponse.json(
    { candidates: liveCandidates },
    {
      headers: {
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      },
    },
  );
}
