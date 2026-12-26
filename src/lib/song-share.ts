import type { LineProgress, LyricLine, Song } from "./types";

export type SharedSongPayload = {
  type: "popover-song";
  version: 1;
  title: string;
  artist: string;
  youtubeUrl?: string;
  videoId?: string;
  thumbnail?: string;
  duration?: number;
  syncOffsetMs?: number;
  lyrics: Array<{
    start: number;
    end: number;
    english: string;
    korean?: string;
    note?: string;
  }>;
  progress?: {
    lineProgress?: Record<string, Partial<LineProgress>>;
  };
};

export type ParsedSongImport = {
  title: string;
  artist: string;
  videoId?: string;
  thumbnail?: string;
  duration: number;
  syncOffsetMs: number;
  hasTimestamps: boolean;
  lyrics: LyricLine[];
  lineProgressByIndex?: Record<number, Partial<LineProgress>>;
};

export function extractYouTubeVideoId(input?: string | null): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.hostname === "youtu.be") {
      const id = url.pathname.split("/")[1]?.slice(0, 11);
      return id && /^[\w-]{11}$/.test(id) ? id : undefined;
    }
    if (url.hostname.endsWith("youtube.com")) {
      if (url.pathname.startsWith("/shorts/") || url.pathname.startsWith("/embed/")) {
        const id = url.pathname.split("/")[2]?.slice(0, 11);
        return id && /^[\w-]{11}$/.test(id) ? id : undefined;
      }
      const id = url.searchParams.get("v")?.slice(0, 11);
      return id && /^[\w-]{11}$/.test(id) ? id : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function parseTimeInput(raw: string | number | undefined | null): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^\[|\]$/g, "");
  if (!cleaned) return null;

  const mmss = cleaned.match(/^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
  if (mmss) {
    const minutes = Number(mmss[1]);
    const seconds = Number(mmss[2]);
    const fraction = mmss[3] ? Number(mmss[3].padEnd(3, "0").slice(0, 3)) / 1000 : 0;
    return minutes * 60 + seconds + fraction;
  }

  const numeric = Number(cleaned);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

export function formatEditableTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs.toFixed(1)}`;
}

export function serializeSongForShare(song: Song, includeProgress = false): string {
  const lineProgress: Record<string, Partial<LineProgress>> = {};
  if (includeProgress) {
    song.lyrics.forEach((line, index) => {
      const entry = song.progress.lineProgress[line.id];
      if (!entry) return;
      if (entry.starred || entry.completed || entry.bestScore > 0 || entry.attempts > 0) {
        lineProgress[String(index)] = {
          starred: entry.starred,
          completed: entry.completed,
          bestScore: entry.bestScore,
          attempts: entry.attempts,
          wordDrafts: entry.wordDrafts,
          wordResults: entry.wordResults,
        };
      }
    });
  }

  const payload: SharedSongPayload = {
    type: "popover-song",
    version: 1,
    title: song.title,
    artist: song.artist,
    ...(song.videoId ? { youtubeUrl: `https://youtu.be/${song.videoId}`, videoId: song.videoId } : {}),
    thumbnail: song.thumbnail,
    duration: song.duration,
    syncOffsetMs: song.syncOffsetMs || 0,
    lyrics: song.lyrics.map((line) => ({
      start: Math.round(line.start * 1000) / 1000,
      end: Math.round(line.end * 1000) / 1000,
      english: line.english,
      ...(line.korean ? { korean: line.korean } : {}),
      ...(line.note ? { note: line.note } : {}),
    })),
    ...(includeProgress && Object.keys(lineProgress).length ? { progress: { lineProgress } } : {}),
  };

  return JSON.stringify(payload, null, 2);
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    throw new Error("유효한 JSON 객체를 찾지 못했습니다. { ... } 형식의 데이터를 붙여 넣어주세요.");
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
}

export function parseSharedSongJson(raw: string): ParsedSongImport {
  const root = extractJsonObject(raw);

  // If the user pasted a full Popover backup file (version: 1, songs: [...]), pick the selected/first non-demo song
  const sourceObject: Record<string, unknown> = (() => {
    if (Array.isArray(root.songs) && root.songs.length > 0) {
      const selectedId = typeof root.selectedSongId === "string" ? root.selectedSongId : "";
      const chosen =
        (root.songs as Array<Record<string, unknown>>).find((item) => item.id === selectedId) ??
        (root.songs as Array<Record<string, unknown>>).find((item) => item.id !== "popover-demo") ??
        (root.songs[0] as Record<string, unknown>);
      return chosen;
    }
    return root;
  })();

  const rawLines = Array.isArray(sourceObject.lyrics)
    ? sourceObject.lyrics
    : Array.isArray(sourceObject.lines)
      ? sourceObject.lines
      : null;

  if (!rawLines || rawLines.length === 0) {
    throw new Error("가사 배열(lyrics 또는 lines)을 찾지 못했습니다.");
  }

  const videoId =
    extractYouTubeVideoId(typeof sourceObject.videoId === "string" ? sourceObject.videoId : undefined) ??
    extractYouTubeVideoId(typeof sourceObject.youtubeUrl === "string" ? sourceObject.youtubeUrl : undefined) ??
    extractYouTubeVideoId(typeof sourceObject.url === "string" ? sourceObject.url : undefined) ??
    extractYouTubeVideoId(typeof sourceObject.youtube === "string" ? sourceObject.youtube : undefined);

  const title = (typeof sourceObject.title === "string" && sourceObject.title.trim()) || "가져온 학습 곡";
  const artist = (typeof sourceObject.artist === "string" && sourceObject.artist.trim()) || "Unknown Artist";
  const syncOffsetMs =
    typeof sourceObject.syncOffsetMs === "number" && Number.isFinite(sourceObject.syncOffsetMs)
      ? sourceObject.syncOffsetMs
      : 0;

  let timedCount = 0;
  const parsedDrafts = (rawLines as Array<Record<string, unknown>>)
    .map((entry) => {
      const english = String(entry.english ?? entry.text ?? entry.en ?? "").trim();
      if (!english) return null;
      const koreanRaw = entry.korean ?? entry.translation ?? entry.ko;
      const noteRaw = entry.note ?? entry.studyNote ?? entry.explanation;
      const start = parseTimeInput((entry.start ?? entry.time ?? entry.timestamp) as string | number | undefined);
      const end = parseTimeInput(entry.end as string | number | undefined);
      if (start !== null) timedCount += 1;
      return {
        english,
        korean: typeof koreanRaw === "string" && koreanRaw.trim() ? koreanRaw.trim() : undefined,
        note: typeof noteRaw === "string" && noteRaw.trim() ? noteRaw.trim() : undefined,
        start,
        end,
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  if (!parsedDrafts.length) {
    throw new Error("영어 가사 문장(english)이 비어 있습니다.");
  }

  const hasTimestamps = timedCount > 0;
  const defaultFirstStart =
    parseTimeInput(sourceObject.firstLineStart as string | number | undefined) ?? 2;
  const defaultStep =
    typeof sourceObject.lineInterval === "number" && sourceObject.lineInterval > 0.5
      ? sourceObject.lineInterval
      : 4.2;

  const lyrics: LyricLine[] = parsedDrafts.map((item, index, list) => {
    const start = item.start ?? (index === 0 ? defaultFirstStart : (list[index - 1]?.start ?? defaultFirstStart + (index - 1) * defaultStep) + defaultStep);
    const nextStart = list[index + 1]?.start;
    const end =
      item.end !== null && item.end > start
        ? item.end
        : nextStart !== null && nextStart !== undefined && nextStart > start
          ? nextStart
          : start + defaultStep;
    return {
      id: crypto.randomUUID(),
      start: Math.round(start * 1000) / 1000,
      end: Math.round(end * 1000) / 1000,
      english: item.english,
      korean: item.korean,
      note: item.note,
    };
  });

  // Extract optional progress map (either indexed 0..N from SharedSongPayload or keyed by original line IDs)
  const lineProgressByIndex: Record<number, Partial<LineProgress>> = {};
  const progressObj = sourceObject.progress as { lineProgress?: Record<string, Partial<LineProgress>> } | undefined;
  if (progressObj?.lineProgress && typeof progressObj.lineProgress === "object") {
    Object.entries(progressObj.lineProgress).forEach(([key, value]) => {
      if (/^\d+$/.test(key)) {
        lineProgressByIndex[Number(key)] = value;
      }
    });
    // Also check if source lyrics had IDs
    (rawLines as Array<Record<string, unknown>>).forEach((entry, index) => {
      if (typeof entry.id === "string" && progressObj.lineProgress?.[entry.id]) {
        lineProgressByIndex[index] = progressObj.lineProgress[entry.id];
      }
    });
  }

  const rawDuration = typeof sourceObject.duration === "number" && sourceObject.duration > 0 ? sourceObject.duration : 0;
  const duration = Math.max(rawDuration, lyrics.at(-1)?.end ?? 240);
  const thumbnail =
    (typeof sourceObject.thumbnail === "string" && sourceObject.thumbnail.trim()) ||
    (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "/popover-demo-cover.png");

  return {
    title,
    artist,
    videoId,
    thumbnail,
    duration,
    syncOffsetMs,
    hasTimestamps,
    lyrics,
    lineProgressByIndex: Object.keys(lineProgressByIndex).length ? lineProgressByIndex : undefined,
  };
}

export function reanchorLyricsStart(
  lyrics: LyricLine[],
  firstLineStartSeconds: number,
  hasTimestamps: boolean,
  stepSeconds = 4.2,
): LyricLine[] {
  if (!lyrics.length) return lyrics;
  const round = (val: number) => Math.max(0, Math.round(val * 1000) / 1000);

  if (!hasTimestamps) {
    return lyrics.map((line, index) => ({
      ...line,
      start: round(firstLineStartSeconds + index * stepSeconds),
      end: round(firstLineStartSeconds + (index + 1) * stepSeconds),
    }));
  }

  const delta = firstLineStartSeconds - lyrics[0].start;
  return lyrics.map((line) => {
    const nextStart = round(line.start + delta);
    const duration = Math.max(0.5, line.end - line.start);
    return {
      ...line,
      start: nextStart,
      end: round(nextStart + duration),
    };
  });
}

export function buildMaterializedSong(
  parsed: ParsedSongImport,
  overrides?: {
    videoId?: string;
    title?: string;
    artist?: string;
    thumbnail?: string;
    firstLineStart?: number | null;
    stepSeconds?: number;
  },
): Song {
  const now = Date.now();
  const videoId = overrides?.videoId ?? parsed.videoId;
  const lyrics =
    overrides?.firstLineStart !== undefined && overrides.firstLineStart !== null
      ? reanchorLyricsStart(parsed.lyrics, overrides.firstLineStart, parsed.hasTimestamps, overrides.stepSeconds)
      : parsed.lyrics;

  const lineProgress: Record<string, LineProgress> = {};
  if (parsed.lineProgressByIndex) {
    lyrics.forEach((line, index) => {
      const saved = parsed.lineProgressByIndex?.[index];
      if (!saved) return;
      lineProgress[line.id] = {
        draft: saved.draft ?? "",
        wordDrafts: saved.wordDrafts ?? [],
        wordResults: saved.wordResults ?? [],
        revealed: Boolean(saved.revealed),
        starred: Boolean(saved.starred),
        attempts: saved.attempts ?? 0,
        bestScore: saved.bestScore ?? 0,
        completed: Boolean(saved.completed),
      };
    });
  }

  return {
    id: crypto.randomUUID(),
    title: overrides?.title?.trim() || parsed.title,
    artist: overrides?.artist?.trim() || parsed.artist,
    videoId,
    thumbnail:
      overrides?.thumbnail ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : parsed.thumbnail || "/popover-demo-cover.png"),
    duration: Math.max(parsed.duration, lyrics.at(-1)?.end ?? 240),
    source: "shared",
    lyrics,
    syncOffsetMs: parsed.syncOffsetMs,
    createdAt: now,
    progress: {
      position: 0,
      activeLine: 0,
      lineProgress,
      lastStudiedAt: now,
    },
  };
}

export function buildTranslationPrompt(song: Pick<Song, "title" | "artist" | "lyrics">) {
  return `You are creating a Korean study translation for an English pop song.

SONG
Title: ${song.title}
Artist: ${song.artist}
Line count: ${song.lyrics.length}

Rules:
1. Translate every numbered English line into direct, natural Korean that maps cleanly back to the English words. Do not add extra words or literary embellishment.
2. Translate identical repeated English lines identically.
3. "note" MUST default to null (most lines should be null). Only write a note when literal word-by-word reading would genuinely confuse a learner (non-obvious idiom, phrasal verb, slang, cultural allusion, or tricky lyric omission).
4. NEVER explain basic vocabulary, common contractions (don't, gonna, wanna, I'm, 'cause), obvious grammar, song mood/emotion, or restate the Korean translation.
5. When "note" is needed, write ONLY a bare dictionary-style gloss (e.g. "play it cool: 태연한 척하다") with no filler endings like "~라는 뜻입니다".

Return ONLY valid JSON:
{
  "version": 1,
  "lines": [
    { "index": 1, "english": "exact original line", "korean": "직관적인 한국어 해석", "note": null }
  ]
}

The lines array must contain exactly ${song.lyrics.length} items. Copy each English line verbatim.

LYRICS
${song.lyrics.map((line, index) => `${index + 1}. ${line.english}`).join("\n")}`;
}

export function buildExternalSongCreationPrompt() {
  return `아래 팝송(또는 영어 영상) 가사를 영어 듣기·받아쓰기 학습용 JSON으로 정리해줘.

규칙:
1. 한 번에 듣고 받아쓰기 좋은 자연스러운 호흡(4~12단어 내외)으로 문장을 나눌 것.
2. korean에는 원문 영어 어순·의미와 직관적으로 대응되는 자연스러운 한국어 해석만 적을 것.
3. note는 기본적으로 null로 둘 것(대부분 null). 직역하면 오해하기 쉬운 숙어·슬랭·생략 구문이 있을 때만 "표현: 핵심 뜻" 형태로 짧게 적고, 감정 해설이나 불필요한 부연 설명("~라는 뜻입니다" 등)은 절대 덧붙이지 말 것.
4. 타임스탬프(초 단위 start/end)를 알고 있다면 적고, 모르면 생략할 것(앱에서 YouTube 영상과 싱크를 맞출 예정).

반드시 아래 JSON 객체만 출력해줘:
{
  "type": "popover-song",
  "version": 1,
  "title": "곡 제목",
  "artist": "아티스트",
  "youtubeUrl": "https://www.youtube.com/watch?v=VIDEO_ID",
  "lyrics": [
    {
      "start": 0,
      "end": 4.5,
      "english": "영어 문장",
      "korean": "한국어 해석",
      "note": null
    }
  ]
}`;
}
