import type { LyricMergeSuggestion } from "./lyric-merge";
import { loadOpenAIApiKey, loadOpenAIModel } from "./openai-key";
import type { Song } from "./types";

export type YouTubeResolved = {
  videoId: string;
  title: string;
  artist: string;
  thumbnail: string;
  originalTitle?: string;
  originalChannel?: string;
  searchQuery?: string;
};

type RefinedMetadata = {
  title?: string;
  artist?: string;
  searchQuery?: string;
  confidence?: number;
};

export async function resolveYouTubeWithMetadata(input: string): Promise<YouTubeResolved> {
  const response = await fetch("/api/youtube/resolve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: input.trim() }),
  });
  const resolved = (await response.json()) as YouTubeResolved & { error?: string };
  if (!response.ok) {
    throw new Error(resolved.error ?? "YouTube 영상을 확인하지 못했습니다.");
  }

  const rawTitle = String(resolved.originalTitle ?? resolved.title ?? "").trim();
  const rawChannel = String(resolved.originalChannel ?? resolved.artist ?? "").trim();
  if (!rawTitle || rawTitle === "YouTube video") return resolved;

  try {
    const metadataResponse = await fetch("/api/music/metadata", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: rawTitle,
        channel: rawChannel,
        apiKey: loadOpenAIApiKey(),
      }),
    });
    if (!metadataResponse.ok) return resolved;

    const metadata = (await metadataResponse.json()) as RefinedMetadata;
    const title = metadata.title?.trim();
    const artist = metadata.artist?.trim();
    if (!title || !artist) return resolved;

    return {
      ...resolved,
      title,
      artist,
      searchQuery: metadata.searchQuery?.trim() || `${artist} ${title}`,
    };
  } catch {
    return resolved;
  }
}

export async function requestLyricMergeSuggestions(
  target: Pick<Song, "title" | "artist" | "lyrics">,
): Promise<LyricMergeSuggestion[]> {
  let lastError = "가사 구조 분석에 실패했습니다.";
  const apiKey = loadOpenAIApiKey();
  const model = loadOpenAIModel();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch("/api/lyrics/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apiKey,
        model,
        title: target.title,
        artist: target.artist,
        lyrics: target.lyrics.map(({ start, end, english }) => ({ start, end, english })),
      }),
    });
    const data = (await response.json()) as {
      merges?: LyricMergeSuggestion[];
      error?: string;
      code?: string;
    };
    if (response.ok) return data.merges ?? [];
    lastError = data.error ?? lastError;
    if (data.code !== "UPSTREAM_TIMEOUT" || attempt === 1) break;
  }
  throw new Error(lastError);
}

export async function requestTranslationBatch(params: {
  title: string;
  artist: string;
  lyrics: string[];
  startIndex: number;
  endIndex: number;
  existingTranslations: Array<string | null>;
  existingNotes: Array<string | null>;
  translationOnly?: boolean;
}) {
  const response = await fetch("/api/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...params,
      apiKey: loadOpenAIApiKey(),
      model: loadOpenAIModel(),
    }),
  });
  const data = (await response.json()) as {
    translations?: string[];
    studyNotes?: Array<string | null>;
    error?: string;
  };
  if (!response.ok || !data.translations) {
    throw new Error(data.error ?? "번역 요청에 실패했습니다.");
  }
  return {
    translations: data.translations,
    studyNotes: data.studyNotes ?? [],
  };
}

export async function requestJsonSyntaxRepair(raw: string, expectedLineCount: number): Promise<string> {
  const response = await fetch("/api/translate/repair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      raw,
      expectedLineCount,
      apiKey: loadOpenAIApiKey(),
      model: loadOpenAIModel(),
    }),
  });
  const data = (await response.json()) as { repaired?: string; error?: string };
  if (!response.ok || !data.repaired) {
    throw new Error(data.error ?? "JSON 자동 복구에 실패했습니다.");
  }
  return data.repaired;
}
