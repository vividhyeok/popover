import { demoSong } from "./demo";
import type { PersistedState } from "./types";

export const STORAGE_KEY = "popover.study.v1";

export const defaultState: PersistedState = {
  version: 1,
  songs: [demoSong],
  selectedSongId: demoSong.id,
  settings: {
    maxSongs: 12,
    autoAdvance: true,
    showKoreanInDictation: false,
    dictationAutoRepeat: true,
    showTrackerKorean: true,
    fontScale: "normal",
    theme: "light",
    listenShowKorean: true,
    listenShowNote: true,
  },
};

export function loadState(): PersistedState {
  if (typeof window === "undefined") return defaultState;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (parsed.version !== 1 || !Array.isArray(parsed.songs)) return defaultState;

    // Backfill demo notes onto the unmodified built-in demo track if missing
    const songs = parsed.songs.map((song) => {
      if (song.id !== demoSong.id) return song;
      return {
        ...song,
        lyrics: song.lyrics.map((line, index) => ({
          ...line,
          note: line.note ?? demoSong.lyrics[index]?.note,
        })),
      };
    });

    return {
      ...defaultState,
      ...parsed,
      songs,
      selectedSongId: parsed.selectedSongId ?? songs[0]?.id ?? "",
      settings: {
        ...defaultState.settings,
        ...parsed.settings,
      },
    };
  } catch {
    return defaultState;
  }
}

export function saveState(state: PersistedState) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}
