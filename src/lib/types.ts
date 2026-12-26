export type StudyMode = "listen" | "dictation";

export type LyricLine = {
  id: string;
  start: number;
  end: number;
  english: string;
  korean?: string;
  note?: string;
};

export type LineProgress = {
  draft: string;
  wordDrafts?: string[];
  wordResults?: Array<"correct" | "wrong" | "skipped" | null>;
  revealed?: boolean;
  starred?: boolean;
  attempts: number;
  bestScore: number;
  completed: boolean;
};

export type SongProgress = {
  position: number;
  activeLine: number;
  lineProgress: Record<string, LineProgress>;
  lastStudiedAt: number;
};

export type Song = {
  id: string;
  title: string;
  artist: string;
  videoId?: string;
  thumbnail: string;
  duration: number;
  source: "demo" | "genie" | "manual" | "shared";
  genieId?: string;
  lyrics: LyricLine[];
  originalLyrics?: LyricLine[];
  syncOffsetMs: number;
  createdAt: number;
  progress: SongProgress;
};

export type AppSettings = {
  maxSongs: number;
  autoAdvance: boolean;
  showKoreanInDictation: boolean;
  dictationAutoRepeat: boolean;
  showTrackerKorean: boolean;
  fontScale: "normal" | "large";
  theme: "light" | "dark";
  listenShowKorean: boolean;
  listenShowNote: boolean;
};

export type PersistedState = {
  version: 1;
  songs: Song[];
  selectedSongId: string;
  settings: AppSettings;
};
