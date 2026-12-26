"use client";

import {
  AlertCircle,
  Check,
  ChevronRight,
  CircleCheck,
  Clock3,
  ExternalLink,
  Eye,
  Headphones,
  Keyboard,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  MoreHorizontal,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Share2,
  SkipBack,
  SkipForward,
  Sparkles,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import {
  requestLyricMergeSuggestions,
  requestTranslationBatch,
} from "@/lib/ai-client";
import { formatTime, normalizeAnswer } from "@/lib/lrc";
import { mergeLyricLines } from "@/lib/lyric-merge";
import { loadOpenAIApiKey } from "@/lib/openai-key";
import { formatEditableTime, parseTimeInput } from "@/lib/song-share";
import { loadState, saveState } from "@/lib/storage";
import type { LineProgress, PersistedState, Song, StudyMode } from "@/lib/types";
import { AddSongDialog } from "./add-song-dialog";
import { SettingsDialog } from "./settings-dialog";
import { ShareSongDialog } from "./share-song-dialog";
import { TranslationImportDialog } from "./translation-import-dialog";
import { YouTubePlayer, type YouTubePlayerHandle } from "./youtube-player";

type Toast = { message: string; tone?: "normal" | "error" | "success" };
type LyricFilter = "all" | "starred" | "review";

type SectionKey =
  | "library"
  | "video"
  | "transport"
  | "sync"
  | "listenEnglish"
  | "listenScript"
  | "dictationHint"
  | "dictationCloze"
  | "dictationAnswer"
  | "dictationList";

type SectionState = Record<SectionKey, boolean>;

const SECTION_STORAGE_KEY = "popover.sections.v2";

const DEFAULT_SECTIONS: SectionState = {
  library: false,
  video: true,
  transport: true,
  sync: false,
  listenEnglish: true,
  listenScript: false,
  dictationHint: false,
  dictationCloze: true,
  dictationAnswer: true,
  dictationList: false,
};

const EMPTY_PROGRESS: LineProgress = {
  draft: "",
  wordDrafts: [],
  wordResults: [],
  revealed: false,
  attempts: 0,
  bestScore: 0,
  completed: false,
  starred: false,
};

const LOOP_LEAD_IN_SECONDS = 0.55;
const LOOP_TAIL_SECONDS = 0.4;

const isDictationCharacter = (value: string) => /[\p{L}\p{N}]/u.test(value);
const sanitizeWordDraft = (value: string) => Array.from(value).filter(isDictationCharacter).join("");
const dictationAnswer = (value: string) => Array.from(value).filter(isDictationCharacter).join("");
const normalizeWordAnswer = (value: string) => normalizeAnswer(value).replace(/[\s']/g, "");
const normalizedLineKey = (value: string) =>
  value.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();

const isNonStudyLine = (english: string) => {
  const value = english.trim();
  if (!value) return true;
  if (/^\[[^\]]+\]$/.test(value)) return true;
  return /^(intro|outro|instrumental|interlude|verse\s*\d*|chorus|pre[-\s]?chorus|bridge|hook|refrain|전주|간주|후주)(\s*[:\-].*)?$/i.test(
    value,
  );
};

const sectionLabel = (english: string) => english.trim().replace(/^\[|\]$/g, "");

function DisclosureBar({
  label,
  open,
  summary,
  controlsId,
  onToggle,
  rightSlot,
}: {
  label: string;
  open: boolean;
  summary?: string;
  controlsId: string;
  onToggle: () => void;
  rightSlot?: React.ReactNode;
}) {
  return (
    <div className="po-section-bar">
      <button
        type="button"
        className="po-section-toggle"
        aria-expanded={open}
        aria-controls={controlsId}
        onClick={onToggle}
      >
        <ChevronRight size={15} className="po-chevron" aria-hidden="true" />
        <span className="po-section-label">{label}</span>
        {summary ? <span className="po-section-summary">{summary}</span> : null}
      </button>
      {rightSlot ? <div className="po-section-actions">{rightSlot}</div> : null}
    </div>
  );
}

const emptySubscribe = () => () => {};

function loadInitialSections(loaded: PersistedState): SectionState {
  if (typeof window === "undefined") return DEFAULT_SECTIONS;
  try {
    const savedSections = JSON.parse(
      window.localStorage.getItem(SECTION_STORAGE_KEY) ?? "null",
    ) as Partial<SectionState> | null;
    const merged: SectionState = {
      ...DEFAULT_SECTIONS,
      dictationHint: Boolean(loaded.settings.showKoreanInDictation),
    };
    if (savedSections) {
      (Object.keys(DEFAULT_SECTIONS) as SectionKey[]).forEach((key) => {
        if (typeof savedSections[key] === "boolean") {
          merged[key] = savedSections[key] as boolean;
        }
      });
    }
    if (window.matchMedia("(max-width: 1024px)").matches) {
      merged.library = false;
    }
    return merged;
  } catch {
    return DEFAULT_SECTIONS;
  }
}

export function PopoverAppV2() {
  const hydrated = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [app, setApp] = useState<PersistedState>(() => loadState());
  const [sections, setSections] = useState<SectionState>(() => loadInitialSections(loadState()));
  const [wideVideo, setWideVideo] = useState(false);

  const initialSelectedSong =
    app.songs.find((item) => item.id === app.selectedSongId) ?? app.songs[0];

  const [mode, setMode] = useState<StudyMode>("listen");
  const [currentTime, setCurrentTime] = useState(() => initialSelectedSong?.progress.position || 0);
  const [playerDuration, setPlayerDuration] = useState(() => initialSelectedSong?.duration || 0);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  const [dictationLineIndex, setDictationLineIndex] = useState<number | null>(null);
  const [loopLine, setLoopLine] = useState(false);
  const [listenLoopIndex, setListenLoopIndex] = useState<number | null>(null);
  const [lyricFilter, setLyricFilter] = useState<LyricFilter>("all");

  // Modals & Menus
  const [addModalTab, setAddModalTab] = useState<"youtube" | "json" | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [translationOpen, setTranslationOpen] = useState(false);
  const [songMenuOpen, setSongMenuOpen] = useState(false);

  // Async & Sync Studio states
  const [mergingLyrics, setMergingLyrics] = useState(false);
  const [translateProgress, setTranslateProgress] = useState("");
  const [tapSyncActive, setTapSyncActive] = useState(false);
  const [tapSyncCursor, setTapSyncCursor] = useState(0);
  const [manualStartDraft, setManualStartDraft] = useState<{ key: string; value: string } | null>(
    null,
  );
  const [toast, setToast] = useState<Toast | null>(null);

  const playerRef = useRef<YouTubePlayerHandle>(null);
  const currentTimeRef = useRef(initialSelectedSong?.progress.position || 0);
  const wordInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const focusNextDictationRef = useRef<number | null>(null);
  const activeLyricRowRef = useRef<HTMLDivElement>(null);
  const songMenuRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const toggleSection = useCallback((key: SectionKey) => {
    setSections((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const showToast = useCallback((message: string, tone: Toast["tone"] = "normal") => {
    setToast({ message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setTimeout(() => saveState(app), 160);
    return () => window.clearTimeout(timer);
  }, [app, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(SECTION_STORAGE_KEY, JSON.stringify(sections));
    } catch {
      // Ignore storage quota errors
    }
  }, [hydrated, sections]);

  // Apply theme attribute to documentElement for seamless modal/scrollbar theming
  useEffect(() => {
    if (!hydrated) return;
    document.documentElement.dataset.theme = app.settings.theme;
  }, [app.settings.theme, hydrated]);

  // Close song dropdown menu on outside click or Escape
  useEffect(() => {
    if (!songMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!songMenuRef.current?.contains(event.target as Node)) {
        setSongMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSongMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [songMenuOpen]);

  const song = useMemo(
    () => app.songs.find((item) => item.id === app.selectedSongId) ?? app.songs[0],
    [app.selectedSongId, app.songs],
  );

  const effectiveTime = currentTime + (song?.syncOffsetMs ?? 0) / 1000;

  const trackedIndex = useMemo(() => {
    if (!song?.lyrics.length) return -1;
    let result = -1;
    for (let index = 0; index < song.lyrics.length; index += 1) {
      if (song.lyrics[index].start <= effectiveTime) result = index;
      else break;
    }
    return result;
  }, [effectiveTime, song]);

  const studyLineIndexes = useMemo(
    () =>
      song?.lyrics
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => !isNonStudyLine(line.english))
        .map(({ index }) => index) ?? [],
    [song],
  );

  const studyNumberByIndex = useMemo(() => {
    const map = new Map<number, number>();
    studyLineIndexes.forEach((index, position) => map.set(index, position + 1));
    return map;
  }, [studyLineIndexes]);

  const nearestStudyIndex = useCallback(
    (index: number) => {
      if (!studyLineIndexes.length) return 0;
      const exactOrNext = studyLineIndexes.find((value) => value >= index);
      return exactOrNext ?? studyLineIndexes.at(-1) ?? 0;
    },
    [studyLineIndexes],
  );

  const activeIndex =
    mode === "dictation" && dictationLineIndex !== null
      ? dictationLineIndex
      : mode === "listen" && loopLine && listenLoopIndex !== null
        ? listenLoopIndex
        : trackedIndex >= 0
          ? trackedIndex
          : studyLineIndexes[0] ?? -1;

  const activeLine = activeIndex >= 0 ? song?.lyrics[activeIndex] : undefined;
  const duration = playerDuration || song?.duration || song?.lyrics.at(-1)?.end || 0;
  const activeWords = useMemo(
    () =>
      activeLine && !isNonStudyLine(activeLine.english)
        ? activeLine.english.trim().split(/\s+/).filter(Boolean)
        : [],
    [activeLine],
  );
  const activeProgress = activeLine
    ? song?.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS
    : EMPTY_PROGRESS;

  const totalNotesInSong = useMemo(
    () => song?.lyrics.filter((line) => Boolean(line.note?.trim())).length ?? 0,
    [song],
  );

  const updateSong = useCallback((id: string, updater: (value: Song) => Song) => {
    setApp((state) => ({
      ...state,
      songs: state.songs.map((item) => (item.id === id ? updater(item) : item)),
    }));
  }, []);

  const updateSettings = useCallback((partial: Partial<PersistedState["settings"]>) => {
    setApp((state) => ({
      ...state,
      settings: { ...state.settings, ...partial },
    }));
  }, []);

  const manualStartKey = activeLine ? `${activeLine.id}:${activeLine.start}` : "";
  const displayedManualStart =
    manualStartDraft?.key === manualStartKey
      ? manualStartDraft.value
      : activeLine
        ? formatEditableTime(activeLine.start)
        : "0:00.0";

  const resetPlaybackForSong = useCallback(
    (targetSong: Song | undefined, targetMode: StudyMode) => {
      const initialPos = targetSong?.progress.position || 0;
      currentTimeRef.current = initialPos;
      setCurrentTime(initialPos);
      setPlayerDuration(targetSong?.duration || 0);
      setPlaying(false);
      setLyricFilter("all");
      focusNextDictationRef.current = null;
      setLoopLine(false);
      setListenLoopIndex(null);
      setTapSyncActive(false);
      setTapSyncCursor(0);
      setManualStartDraft(null);
      if (targetMode === "dictation" && targetSong) {
        const firstStudy = targetSong.lyrics.findIndex((line) => !isNonStudyLine(line.english));
        setDictationLineIndex(firstStudy >= 0 ? firstStudy : 0);
      } else {
        setDictationLineIndex(null);
      }
    },
    [],
  );

  const switchMode = useCallback(
    (nextMode: StudyMode) => {
      setMode(nextMode);
      if (nextMode !== "listen") {
        setLoopLine(false);
        setListenLoopIndex(null);
      }
      if (nextMode === "dictation") {
        setDictationLineIndex(nearestStudyIndex(Math.max(trackedIndex, 0)));
      } else {
        focusNextDictationRef.current = null;
        setDictationLineIndex(null);
      }
    },
    [nearestStudyIndex, trackedIndex],
  );

  const seekTo = useCallback(
    (seconds: number) => {
      const safe = Math.max(0, Math.min(seconds, duration || seconds));
      if (song?.videoId) playerRef.current?.seekTo(safe);
      currentTimeRef.current = safe;
      setCurrentTime(safe);
    },
    [duration, song?.videoId],
  );

  const seekLine = useCallback(
    (index: number, leadInSeconds = 0) => {
      if (!song?.lyrics[index]) return;
      const target =
        song.lyrics[index].start - song.syncOffsetMs / 1000 - Math.max(0, leadInSeconds);
      seekTo(target);
    },
    [seekTo, song],
  );

  const maybeLoopAtTime = useCallback(
    (rawTime: number) => {
      if (!song || !activeLine || activeIndex < 0) return false;
      const shouldRepeat = mode === "dictation" ? app.settings.dictationAutoRepeat : loopLine;
      if (!shouldRepeat) return false;
      const eff = rawTime + (song.syncOffsetMs ?? 0) / 1000;
      if (eff < activeLine.end + LOOP_TAIL_SECONDS) return false;
      const target = Math.max(
        0,
        activeLine.start - song.syncOffsetMs / 1000 - LOOP_LEAD_IN_SECONDS,
      );
      if (song.videoId) playerRef.current?.seekTo(target);
      currentTimeRef.current = target;
      setCurrentTime(target);
      return true;
    },
    [activeIndex, activeLine, app.settings.dictationAutoRepeat, loopLine, mode, song],
  );

  // Built-in timer for songs without YouTube videoId (e.g. built-in demo song)
  useEffect(() => {
    if (!playing || !song || song.videoId) return;
    const maxDur = duration || 46;
    const interval = window.setInterval(() => {
      const next = currentTimeRef.current + 0.1 * playbackRate;
      if (maybeLoopAtTime(next)) return;
      if (next >= maxDur) {
        setPlaying(false);
        currentTimeRef.current = 0;
        setCurrentTime(0);
        return;
      }
      currentTimeRef.current = next;
      setCurrentTime(next);
    }, 100);
    return () => window.clearInterval(interval);
  }, [duration, maybeLoopAtTime, playbackRate, playing, song]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  // Persist current playback position periodically
  useEffect(() => {
    if (!song) return;
    const timer = window.setInterval(() => {
      updateSong(song.id, (value) => ({
        ...value,
        progress: {
          ...value.progress,
          position: currentTimeRef.current,
          activeLine: Math.max(activeIndex, 0),
          lastStudiedAt: Date.now(),
        },
      }));
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeIndex, song, updateSong]);

  // Auto-scroll active lyric inside script container when script is open
  const scriptOpen = mode === "listen" ? sections.listenScript : sections.dictationList;
  useEffect(() => {
    const row = activeLyricRowRef.current;
    if (!row || !scriptOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const scroller = row.closest<HTMLElement>(".po-script-list");
      if (!scroller) return;
      const bounds = scroller.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < bounds.top) scroller.scrollTop += item.top - bounds.top - 8;
      else if (item.bottom > bounds.bottom) scroller.scrollTop += item.bottom - bounds.bottom + 8;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeIndex, lyricFilter, mode, scriptOpen]);

  useEffect(() => {
    if (
      mode !== "dictation" ||
      focusNextDictationRef.current !== activeIndex ||
      !sections.dictationCloze
    ) {
      return;
    }
    focusNextDictationRef.current = null;
    if (activeProgress.revealed) return;
    const frame = window.requestAnimationFrame(() => {
      const unfinished = activeWords.findIndex(
        (_, index) => activeProgress.wordResults?.[index] !== "correct",
      );
      const input = wordInputRefs.current[unfinished < 0 ? 0 : unfinished];
      input?.focus({ preventScroll: true });
      input?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    activeIndex,
    activeLine?.id,
    activeProgress.revealed,
    activeProgress.wordResults,
    activeWords,
    mode,
    sections.dictationCloze,
  ]);

  const replayCurrentLine = useCallback(() => {
    if (activeIndex < 0) return;
    seekLine(activeIndex, 0.25);
    if (!playing) {
      if (song?.videoId) playerRef.current?.play();
      else setPlaying(true);
    }
  }, [activeIndex, playing, seekLine, song?.videoId]);

  const navigateStudyLine = useCallback(
    (direction: -1 | 1, focusNext = false) => {
      if (!studyLineIndexes.length) return;
      const position = studyLineIndexes.indexOf(activeIndex);
      const nextPosition = Math.max(
        0,
        Math.min((position < 0 ? 0 : position) + direction, studyLineIndexes.length - 1),
      );
      const next = studyLineIndexes[nextPosition];
      if (mode === "dictation") {
        if (focusNext && next !== activeIndex) {
          focusNextDictationRef.current = next;
          setSections((prev) => (prev.dictationCloze ? prev : { ...prev, dictationCloze: true }));
        }
        setDictationLineIndex(next);
      } else if (loopLine) {
        setListenLoopIndex(next);
      }
      seekLine(next, mode === "listen" && loopLine ? LOOP_LEAD_IN_SECONDS : 0);
    },
    [activeIndex, loopLine, mode, seekLine, studyLineIndexes],
  );

  const handlePlayerTime = useCallback(
    (time: number, nextDuration: number) => {
      if (nextDuration > 0) setPlayerDuration(nextDuration);
      if (playing && maybeLoopAtTime(time)) return;
      currentTimeRef.current = time;
      setCurrentTime(time);
    },
    [maybeLoopAtTime, playing],
  );

  const togglePlayback = useCallback(() => {
    if (!song) return;
    if (song.videoId) playerRef.current?.toggle();
    else setPlaying((value) => !value);
  }, [song]);

  const setRate = (rate: number) => {
    setPlaybackRate(rate);
    playerRef.current?.setRate(rate);
  };

  const cyclePlaybackRate = () => {
    const rates = [0.75, 1, 1.25, 1.5];
    const nextIdx = (rates.indexOf(playbackRate) + 1) % rates.length;
    setRate(rates[nextIdx]);
  };

  const toggleListenLoop = useCallback(() => {
    const next = !loopLine;
    setLoopLine(next);
    if (!next) {
      setListenLoopIndex(null);
      return;
    }
    const target = nearestStudyIndex(Math.max(activeIndex, 0));
    setListenLoopIndex(target);
    seekLine(target, LOOP_LEAD_IN_SECONDS);
  }, [activeIndex, loopLine, nearestStudyIndex, seekLine]);

  // Sync Studio actions
  const nudgeGlobalOffset = (deltaMs: number) => {
    if (!song) return;
    updateSong(song.id, (value) => ({
      ...value,
      syncOffsetMs: Math.round(value.syncOffsetMs + deltaMs),
    }));
  };

  const resetGlobalOffset = () => {
    if (!song) return;
    updateSong(song.id, (value) => ({ ...value, syncOffsetMs: 0 }));
    showToast("전체 싱크 오프셋을 0초로 초기화했습니다.");
  };

  const alignLineToNow = useCallback(
    (index: number) => {
      if (!song?.lyrics[index]) return;
      const exactTime = song.videoId
        ? playerRef.current?.getCurrentTime() ?? currentTimeRef.current
        : currentTimeRef.current;
      const effectiveNow = exactTime + song.syncOffsetMs / 1000;
      const sourceStart = song.lyrics[index].start;
      const delta = effectiveNow - sourceStart;
      const round = (value: number) => Math.max(0, Math.round(value * 1000) / 1000);

      updateSong(song.id, (value) => {
        const shifted = value.lyrics.map((line, lineIndex) =>
          lineIndex >= index
            ? { ...line, start: round(line.start + delta), end: Math.max(round(line.start + delta) + 0.4, round(line.end + delta)) }
            : { ...line },
        );
        if (index > 0 && shifted[index]) {
          shifted[index - 1] = {
            ...shifted[index - 1],
            end: Math.max(shifted[index - 1].start + 0.25, shifted[index].start),
          };
        }
        return { ...value, lyrics: shifted };
      });
      showToast(`${studyNumberByIndex.get(index) ?? index + 1}번 문장부터 현재 재생 위치에 맞췄습니다.`, "success");
    },
    [showToast, song, studyNumberByIndex, updateSong],
  );

  const applyManualLineStart = () => {
    if (!song || activeIndex < 0 || !song.lyrics[activeIndex]) return;
    const parsed = parseTimeInput(displayedManualStart);
    if (parsed === null) {
      showToast("시간 형식을 확인해주세요 (예: 0:14.2 또는 14.2).", "error");
      return;
    }
    const sourceStart = song.lyrics[activeIndex].start;
    const delta = parsed - sourceStart;
    const round = (val: number) => Math.max(0, Math.round(val * 1000) / 1000);

    updateSong(song.id, (value) => {
      const shifted = value.lyrics.map((line, idx) =>
        idx >= activeIndex
          ? {
              ...line,
              start: round(line.start + delta),
              end: Math.max(round(line.start + delta) + 0.4, round(line.end + delta)),
            }
          : { ...line },
      );
      if (activeIndex > 0 && shifted[activeIndex]) {
        shifted[activeIndex - 1] = {
          ...shifted[activeIndex - 1],
          end: Math.max(shifted[activeIndex - 1].start + 0.25, shifted[activeIndex].start),
        };
      }
      return { ...value, lyrics: shifted };
    });
    setManualStartDraft(null);
    showToast("이 문장부터 시작 시점을 업데이트했습니다.", "success");
  };

  const stampTapSyncLine = useCallback(() => {
    if (!song || !studyLineIndexes.length) return;
    const lyricIdx = studyLineIndexes[Math.min(tapSyncCursor, studyLineIndexes.length - 1)];
    if (lyricIdx === undefined) return;
    const exactTime = song.videoId
      ? playerRef.current?.getCurrentTime() ?? currentTimeRef.current
      : currentTimeRef.current;
    const stamped = Math.max(0, Math.round((exactTime + song.syncOffsetMs / 1000) * 1000) / 1000);

    updateSong(song.id, (value) => {
      const nextLyrics = value.lyrics.map((line) => ({ ...line }));
      if (lyricIdx > 0) {
        nextLyrics[lyricIdx - 1].end = Math.max(nextLyrics[lyricIdx - 1].start + 0.3, stamped);
      }
      const oldDuration = Math.max(1.5, nextLyrics[lyricIdx].end - nextLyrics[lyricIdx].start);
      nextLyrics[lyricIdx].start = stamped;
      nextLyrics[lyricIdx].end = Math.round((stamped + oldDuration) * 1000) / 1000;
      return { ...value, lyrics: nextLyrics };
    });

    if (tapSyncCursor < studyLineIndexes.length - 1) {
      setTapSyncCursor((prev) => prev + 1);
    } else {
      setTapSyncActive(false);
      showToast("마지막 문장까지 시작 싱크 기록을 완료했습니다!", "success");
    }
  }, [showToast, song, studyLineIndexes, tapSyncCursor, updateSong]);

  // Global keyboard shortcuts (clean, conflict-free)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
          target.isContentEditable ||
          target.closest(".po-backdrop"))
      ) {
        return;
      }
      if (event.code === "Space" && target instanceof HTMLElement && target.closest("button, summary, a")) {
        return;
      }

      if (event.code === "Space") {
        event.preventDefault();
        togglePlayback();
      } else if (tapSyncActive && event.key.toLowerCase() === "m") {
        event.preventDefault();
        stampTapSyncLine();
      } else if (mode === "listen" && (event.key.toLowerCase() === "j" || event.key === "ArrowLeft")) {
        event.preventDefault();
        navigateStudyLine(-1);
      } else if (mode === "listen" && (event.key.toLowerCase() === "k" || event.key === "ArrowRight")) {
        event.preventDefault();
        navigateStudyLine(1);
      } else if (mode === "listen" && event.key.toLowerCase() === "r") {
        event.preventDefault();
        toggleListenLoop();
      } else if (mode === "listen" && event.key.toLowerCase() === "t") {
        event.preventDefault();
        updateSettings({ listenShowKorean: !app.settings.listenShowKorean });
      } else if (mode === "listen" && event.key.toLowerCase() === "n") {
        event.preventDefault();
        updateSettings({ listenShowNote: !app.settings.listenShowNote });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    app.settings.listenShowKorean,
    app.settings.listenShowNote,
    mode,
    navigateStudyLine,
    stampTapSyncLine,
    tapSyncActive,
    toggleListenLoop,
    togglePlayback,
    updateSettings,
  ]);

  const toggleStar = (lineId: string) => {
    if (!song) return;
    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[lineId] ?? EMPTY_PROGRESS;
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [lineId]: { ...before, starred: !before.starred },
          },
        },
      };
    });
  };

  const focusWord = (index: number) => {
    window.requestAnimationFrame(() => {
      wordInputRefs.current[index]?.focus({ preventScroll: true });
      wordInputRefs.current[index]?.select();
    });
  };

  const setWordDraft = (wordIndex: number, draft: string) => {
    if (!song || !activeLine) return;
    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS;
      const drafts = [...(before.wordDrafts ?? [])];
      const results = [...(before.wordResults ?? [])];
      drafts[wordIndex] = draft;
      results[wordIndex] = null;
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [activeLine.id]: { ...before, wordDrafts: drafts, wordResults: results },
          },
        },
      };
    });
  };

  const checkWord = (wordIndex: number, rawDraft?: string) => {
    if (!song || !activeLine) return false;
    const draft = rawDraft?.trim() ?? activeProgress.wordDrafts?.[wordIndex]?.trim() ?? "";
    if (!draft) return false;
    const correct =
      normalizeWordAnswer(draft) === normalizeWordAnswer(activeWords[wordIndex] ?? "") &&
      !activeProgress.revealed;
    const nextResults = [...(activeProgress.wordResults ?? [])];
    nextResults[wordIndex] = correct ? "correct" : "wrong";
    const correctCount = activeWords.filter((_, index) => nextResults[index] === "correct").length;
    const completed = activeWords.length > 0 && correctCount === activeWords.length;
    const score = activeWords.length ? Math.round((correctCount / activeWords.length) * 100) : 0;

    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS;
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [activeLine.id]: {
              ...before,
              wordResults: nextResults,
              attempts: before.attempts + 1,
              bestScore: Math.max(before.bestScore, score),
              completed: before.completed || completed,
            },
          },
        },
      };
    });

    if (correct) {
      const next = activeWords.findIndex(
        (_, index) => index > wordIndex && nextResults[index] !== "correct",
      );
      if (next >= 0) focusWord(next);
    }
    return completed;
  };

  const checkAllWords = () => {
    if (!song || !activeLine || !activeWords.length || activeProgress.revealed) return;
    const results = activeWords.map((word, index) => {
      const draft = activeProgress.wordDrafts?.[index]?.trim() ?? "";
      return !draft
        ? ("skipped" as const)
        : normalizeWordAnswer(draft) === normalizeWordAnswer(word)
          ? ("correct" as const)
          : ("wrong" as const);
    });
    const correctCount = results.filter((result) => result === "correct").length;
    const completed = correctCount === activeWords.length;
    const score = Math.round((correctCount / activeWords.length) * 100);

    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS;
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [activeLine.id]: {
              ...before,
              wordResults: results,
              attempts: before.attempts + 1,
              bestScore: Math.max(before.bestScore, score),
              completed: before.completed || completed,
            },
          },
        },
      };
    });

    if (completed) {
      setSections((prev) => ({ ...prev, dictationAnswer: true }));
    }
    showToast(
      completed ? "문장을 완벽히 받아적었습니다!" : `${correctCount}/${activeWords.length} 어절 정답 · 오답 빈칸을 다시 확인해보세요.`,
      completed ? "success" : "normal",
    );
  };

  const deferWord = (wordIndex: number) => {
    if (!song || !activeLine) return;
    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS;
      const results = [...(before.wordResults ?? [])];
      if (results[wordIndex] !== "correct") results[wordIndex] = "skipped";
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [activeLine.id]: { ...before, wordResults: results, attempts: before.attempts + 1 },
          },
        },
      };
    });
  };

  const revealAnswer = () => {
    if (!song || !activeLine) return;
    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS;
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [activeLine.id]: { ...before, revealed: true, attempts: before.attempts + 1 },
          },
        },
      };
    });
    setSections((prev) => ({ ...prev, dictationAnswer: true }));
  };

  const resetCurrentDictationLine = () => {
    if (!song || !activeLine) return;
    updateSong(song.id, (value) => {
      const before = value.progress.lineProgress[activeLine.id] ?? EMPTY_PROGRESS;
      return {
        ...value,
        progress: {
          ...value.progress,
          lineProgress: {
            ...value.progress.lineProgress,
            [activeLine.id]: {
              ...before,
              wordDrafts: [],
              wordResults: [],
              revealed: false,
            },
          },
        },
      };
    });
    focusWord(0);
  };

  const translateSong = async (target: Song) => {
    if (translateProgress) return;
    if (!loadOpenAIApiKey()) {
      showToast("OpenAI API 키를 설정하거나 [외부 AI 번역 붙여넣기]를 이용해주세요.", "error");
      setSettingsOpen(true);
      return;
    }

    const batchSize = 10;
    const translations: Array<string | null> = target.lyrics.map((line) => line.korean ?? null);
    const notes: Array<string | null> = target.lyrics.map((line) => line.note ?? null);

    try {
      for (let startIndex = 0; startIndex < target.lyrics.length; startIndex += batchSize) {
        const endIndex = Math.min(startIndex + batchSize, target.lyrics.length);
        setTranslateProgress(`${startIndex + 1}–${endIndex}/${target.lyrics.length}`);
        const data = await requestTranslationBatch({
          title: target.title,
          artist: target.artist,
          lyrics: target.lyrics.map((line) => line.english),
          startIndex,
          endIndex,
          existingTranslations: translations,
          existingNotes: notes,
        });
        data.translations.forEach((translation, offset) => {
          translations[startIndex + offset] = translation;
          notes[startIndex + offset] = data.studyNotes?.[offset] ?? null;
        });
        updateSong(target.id, (value) => ({
          ...value,
          lyrics: value.lyrics.map((line, index) => ({
            ...line,
            korean: translations[index] ?? line.korean,
            note: notes[index] ?? undefined,
          })),
        }));
      }
      showToast("번역과 핵심 표현 해설을 준비했습니다.", "success");
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : "번역 생성에 실패했습니다.", "error");
    } finally {
      setTranslateProgress("");
    }
  };

  const handleAddOrImportSong = (
    nextSong: Song,
    options: { translateAfter: boolean; replaceSongId?: string },
  ) => {
    const replaceId = options.replaceSongId;
    if (replaceId) {
      const mergedSong: Song = { ...nextSong, id: replaceId };
      setApp((state) => ({
        ...state,
        songs: state.songs.map((item) => (item.id === replaceId ? mergedSong : item)),
        selectedSongId: replaceId,
      }));
      resetPlaybackForSong(mergedSong, mode);
      setAddModalTab(null);
      showToast("공유받은 학습 데이터를 현재 곡에 적용했습니다.", "success");
      return true;
    }

    if (app.songs.length >= app.settings.maxSongs) {
      showToast("보관함이 가득 찼습니다. 설정에서 저장 한도를 늘려주세요.", "error");
      return false;
    }

    setApp((state) => ({
      ...state,
      songs: [nextSong, ...state.songs],
      selectedSongId: nextSong.id,
    }));
    resetPlaybackForSong(nextSong, mode);
    setAddModalTab(null);
    if (options.translateAfter && loadOpenAIApiKey()) {
      void translateSong(nextSong);
    }
    showToast("새 학습 곡을 추가했습니다.", "success");
    return true;
  };

  const mergeCurrentSongLyrics = async () => {
    if (!song || mergingLyrics || song.lyrics.length < 2) return;
    setMergingLyrics(true);
    setSongMenuOpen(false);
    try {
      const source = song.originalLyrics?.length
        ? song.originalLyrics.map((line) => ({ ...line }))
        : song.lyrics.map((line) => ({ ...line }));
      const suggestions = await requestLyricMergeSuggestions({ ...song, lyrics: source });
      const merged = mergeLyricLines(source, suggestions);
      if (
        merged.lyrics.length === song.lyrics.length &&
        merged.lyrics.every((line, index) => line.english === song.lyrics[index]?.english)
      ) {
        showToast("이미 학습하기 좋은 문장 단위로 정리되어 있습니다.");
        return;
      }
      const existing = new Map(song.lyrics.map((line) => [normalizedLineKey(line.english), line]));
      const lyrics = merged.lyrics.map((line) => {
        const match = existing.get(normalizedLineKey(line.english));
        return match ? { ...line, korean: match.korean, note: match.note } : line;
      });
      updateSong(song.id, (value) => ({
        ...value,
        lyrics,
        originalLyrics: source,
        progress: { ...value.progress, activeLine: 0, lineProgress: {}, lastStudiedAt: Date.now() },
      }));
      showToast("가사를 문장 단위로 다시 정리했습니다.", "success");
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : "가사 정리에 실패했습니다.", "error");
    } finally {
      setMergingLyrics(false);
    }
  };

  const removeSong = (id: string) => {
    const target = app.songs.find((item) => item.id === id);
    if (!target || !window.confirm(`“${target.title}” 곡을 보관함에서 삭제할까요?`)) return;
    const remaining = app.songs.filter((item) => item.id !== id);
    const switchingCurrent = app.selectedSongId === id;
    const fallbackSong = remaining[0];
    setApp((state) => ({
      ...state,
      songs: remaining,
      selectedSongId: switchingCurrent ? fallbackSong?.id ?? "" : state.selectedSongId,
    }));
    if (switchingCurrent) {
      resetPlaybackForSong(fallbackSong, mode);
    }
  };

  const reviewCandidates = useMemo(() => {
    if (!song) return [] as number[];
    return studyLineIndexes
      .map((index) => {
        const line = song.lyrics[index];
        const progress = song.progress.lineProgress[line.id];
        if (!progress) return null;
        const wordCount = Math.max(1, line.english.trim().split(/\s+/).length);
        const extraAttempts = Math.max(0, progress.attempts - wordCount);
        const score =
          (progress.starred ? 120 : 0) +
          (progress.revealed ? 80 : 0) +
          (progress.completed ? 0 : 30) +
          Math.max(0, 100 - progress.bestScore) +
          Math.min(extraAttempts, 10) * 6;
        return score > 0 ? { index, score } : null;
      })
      .filter((item): item is { index: number; score: number } => Boolean(item))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((item) => item.index);
  }, [song, studyLineIndexes]);

  const starredIndexes = useMemo(
    () =>
      song
        ? studyLineIndexes.filter((index) => song.progress.lineProgress[song.lyrics[index].id]?.starred)
        : [],
    [song, studyLineIndexes],
  );

  const visibleIndexes =
    lyricFilter === "starred"
      ? starredIndexes
      : lyricFilter === "review"
        ? reviewCandidates
        : song?.lyrics.map((_, index) => index) ?? [];

  const completedCount = song
    ? studyLineIndexes.filter((index) => song.progress.lineProgress[song.lyrics[index].id]?.completed)
        .length
    : 0;
  const activeCorrectCount =
    activeProgress.wordResults?.filter((result) => result === "correct").length ?? 0;
  const activeWordsCompleted = activeWords.length > 0 && activeCorrectCount === activeWords.length;

  const tapSyncTargetIndex = studyLineIndexes[Math.min(tapSyncCursor, Math.max(0, studyLineIndexes.length - 1))];
  const tapSyncTargetLine = tapSyncTargetIndex !== undefined ? song?.lyrics[tapSyncTargetIndex] : undefined;

  if (!hydrated) {
    return <div className="po-loading">Popover를 불러오고 있습니다…</div>;
  }

  return (
    <div
      className={`po-shell ${app.settings.fontScale === "large" ? "po-scale-lg" : ""}`}
      data-theme={app.settings.theme}
    >
      {/* Slim, Single-Row Top Bar across Desktop & Mobile */}
      <header className="po-header">
        <div className="po-header-left">
          <button
            type="button"
            className={`po-nav-btn ${sections.library ? "active" : ""}`}
            aria-expanded={sections.library}
            aria-controls="po-library-drawer"
            onClick={() => toggleSection("library")}
            title="보관함 열기/접기"
          >
            <PanelLeft size={16} />
            <span className="po-hide-xs">보관함</span>
            <span className="po-count-pill">{app.songs.length}</span>
          </button>
          <span className="po-brand po-hide-sm">popover</span>
        </div>

        <nav className="po-mode-nav" aria-label="학습 모드">
          <button
            type="button"
            aria-pressed={mode === "listen"}
            className={mode === "listen" ? "active" : ""}
            onClick={() => switchMode("listen")}
          >
            <Headphones size={15} />
            <span>듣기</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === "dictation"}
            className={mode === "dictation" ? "active" : ""}
            onClick={() => switchMode("dictation")}
          >
            <Keyboard size={15} />
            <span>받아쓰기</span>
          </button>
        </nav>

        <div className="po-header-right">
          <button
            type="button"
            className="po-icon-btn"
            aria-label={app.settings.theme === "dark" ? "라이트 테마로 전환" : "다크 테마로 전환"}
            title={app.settings.theme === "dark" ? "라이트 테마" : "다크 테마"}
            onClick={() =>
              updateSettings({ theme: app.settings.theme === "dark" ? "light" : "dark" })
            }
          >
            {app.settings.theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            className="po-icon-btn"
            aria-label="설정"
            title="설정"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 size={16} />
          </button>
          <button
            type="button"
            className="po-btn po-btn-primary po-add-trigger"
            onClick={() => setAddModalTab("youtube")}
          >
            <Plus size={15} />
            <span>곡 추가</span>
          </button>
        </div>
      </header>

      <div className={`po-body ${sections.library ? "with-library" : ""}`}>
        {/* Mobile backdrop when Library sheet is open */}
        {sections.library ? (
          <div
            className="po-library-backdrop"
            aria-hidden="true"
            onClick={() => setSections((prev) => ({ ...prev, library: false }))}
          />
        ) : null}

        {/* Collapsible Song Library Drawer (0px wasted when closed) */}
        <aside
          id="po-library-drawer"
          className={`po-library ${sections.library ? "open" : "closed"}`}
          aria-hidden={!sections.library}
        >
          <div className="po-library-top">
            <div>
              <strong>보관함</strong>
              <span>
                {app.songs.length} / {app.settings.maxSongs}곡
              </span>
            </div>
            <div className="po-inline-btns">
              <button
                type="button"
                className="po-btn po-btn-xs po-btn-secondary"
                onClick={() => setAddModalTab("json")}
                title="JSON 붙여넣기로 곡 추가"
              >
                JSON 추가
              </button>
              <button
                type="button"
                className="po-icon-btn"
                aria-label="보관함 접기"
                onClick={() => toggleSection("library")}
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="po-library-list">
            {app.songs.map((item) => {
              const isCurrent = item.id === song?.id;
              return (
                <div key={item.id} className={`po-song-item ${isCurrent ? "active" : ""}`}>
                  <button
                    type="button"
                    className="po-song-select"
                    onClick={() => {
                      setApp((state) => ({ ...state, selectedSongId: item.id }));
                      resetPlaybackForSong(item, mode);
                      if (window.matchMedia("(max-width: 1024px)").matches) {
                        setSections((prev) => ({ ...prev, library: false }));
                      }
                    }}
                  >
                    <span
                      className="po-song-thumb"
                      style={{ backgroundImage: `url(${item.thumbnail})` }}
                    />
                    <span className="po-song-meta">
                      <b>{item.title}</b>
                      <small>{item.artist}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="po-song-remove"
                    aria-label={`${item.title} 삭제`}
                    onClick={() => removeSong(item.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
            {!app.songs.length ? (
              <div className="po-empty-box">
                <p>보관함이 비어 있습니다.</p>
                <button
                  type="button"
                  className="po-btn po-btn-secondary"
                  onClick={() => setAddModalTab("youtube")}
                >
                  <Plus size={14} /> 첫 곡 추가하기
                </button>
              </div>
            ) : null}
          </div>
        </aside>

        {/* Main Centered Study Stage */}
        <main className={`po-main ${wideVideo && mode === "listen" ? "po-wide-stage" : ""}`}>
          {song ? (
            <div className="po-stage-container">
              {/* Song Title & Purposeful Action Bar */}
              <div className="po-song-bar">
                <div className="po-song-heading">
                  <h1>{song.title}</h1>
                  <p>
                    {song.artist}
                    {translateProgress ? (
                      <span className="po-live-badge">
                        <Loader2 size={12} className="po-spin" /> AI 번역 중 ({translateProgress})
                      </span>
                    ) : null}
                  </p>
                </div>

                <div className="po-song-tools">
                  <button
                    type="button"
                    className="po-btn po-btn-sm po-btn-secondary"
                    onClick={() => setShareOpen(true)}
                    title="PC·모바일 간 학습 데이터 JSON 복사 및 공유"
                  >
                    <Share2 size={14} />
                    <span>공유</span>
                  </button>

                  <button
                    type="button"
                    className={`po-btn po-btn-sm po-btn-secondary ${sections.sync ? "active" : ""}`}
                    aria-expanded={sections.sync}
                    onClick={() => toggleSection("sync")}
                    title="가사 시작 시점 및 싱크 맞추기"
                  >
                    <Clock3 size={14} />
                    <span>싱크</span>
                  </button>

                  <div className="po-menu-wrap" ref={songMenuRef}>
                    <button
                      type="button"
                      className="po-icon-btn po-btn-bordered"
                      aria-label="곡 학습 도구 메뉴"
                      aria-expanded={songMenuOpen}
                      onClick={() => setSongMenuOpen((prev) => !prev)}
                    >
                      <MoreHorizontal size={17} />
                    </button>
                    {songMenuOpen ? (
                      <div className="po-dropdown" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSongMenuOpen(false);
                            void translateSong(song);
                          }}
                          disabled={Boolean(translateProgress)}
                        >
                          <Sparkles size={14} />
                          {translateProgress ? `번역 중 (${translateProgress})` : "GPT 번역 · 핵심 해설 생성"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSongMenuOpen(false);
                            setTranslationOpen(true);
                          }}
                        >
                          <Eye size={14} />
                          외부 AI 프롬프트로 번역 붙여넣기
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void mergeCurrentSongLyrics()}
                          disabled={mergingLyrics}
                        >
                          <Link2 size={14} />
                          {mergingLyrics ? "문장 정리 중…" : "가사 문장 단위 재정리"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSongMenuOpen(false);
                            setAddModalTab("json");
                          }}
                        >
                          <Plus size={14} />
                          JSON 붙여넣기로 곡 가져오기
                        </button>
                        {song.videoId ? (
                          <a
                            role="menuitem"
                            href={`https://youtu.be/${song.videoId}`}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() => setSongMenuOpen(false)}
                          >
                            <ExternalLink size={14} />
                            YouTube에서 영상 열기
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* 1. Collapsible Video Section (Keeps YouTube player mounted when folded so audio never stops!) */}
              <section className="po-section po-video-section">
                <DisclosureBar
                  label="영상"
                  open={sections.video}
                  summary={
                    !sections.video
                      ? `${playing ? "오디오 재생 중" : "일시정지"} · ${formatTime(currentTime)}`
                      : undefined
                  }
                  controlsId="po-video-panel"
                  onToggle={() => toggleSection("video")}
                  rightSlot={
                    sections.video && mode === "listen" ? (
                      <button
                        type="button"
                        className="po-subtle-btn po-hide-mobile"
                        onClick={() => setWideVideo((prev) => !prev)}
                        title={wideVideo ? "기본 크기로 보기" : "영상을 더 크게 보기"}
                      >
                        {wideVideo ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                        <span>{wideVideo ? "기본 화면" : "극장 화면"}</span>
                      </button>
                    ) : null
                  }
                />

                <div
                  id="po-video-panel"
                  className={`po-video-collapsible ${mode} ${wideVideo ? "wide" : ""} ${
                    sections.video ? "open" : "collapsed"
                  }`}
                >
                  <div className="po-video-frame">
                    {song.videoId ? (
                      <YouTubePlayer
                        key={`${song.id}-${song.videoId}`}
                        ref={playerRef}
                        videoId={song.videoId}
                        initialTime={song.progress.position}
                        playbackRate={playbackRate}
                        onTime={handlePlayerTime}
                        onPlayingChange={setPlaying}
                        onReadyChange={() => undefined}
                      />
                    ) : (
                      <div
                        className="po-demo-visual"
                        style={{ backgroundImage: `url(${song.thumbnail})` }}
                        onClick={togglePlayback}
                        role="button"
                        tabIndex={0}
                        aria-label={playing ? "데모 트랙 일시정지" : "데모 트랙 재생"}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") togglePlayback();
                        }}
                      >
                        <div className="po-demo-overlay">
                          <span>DEMO AUDIO TRACK</span>
                          <strong>{playing ? "재생 중 · 문장이 시간에 맞춰 전환됩니다" : "클릭하거나 아래 재생 버튼을 눌러 시작하세요"}</strong>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {/* 2. Collapsible Unified Transport & Scrubber Section (Right below video — always visible, zero overlap!) */}
              <section className="po-section po-transport-section">
                <DisclosureBar
                  label="재생 컨트롤"
                  open={sections.transport}
                  summary={!sections.transport ? `${formatTime(currentTime)} / ${formatTime(duration)}` : undefined}
                  controlsId="po-transport-panel"
                  onToggle={() => toggleSection("transport")}
                  rightSlot={
                    !sections.transport ? (
                      <button
                        type="button"
                        className="po-subtle-btn"
                        onClick={togglePlayback}
                        aria-label={playing ? "일시정지" : "재생"}
                      >
                        {playing ? <Pause size={13} /> : <Play size={13} />}
                        <span>{playing ? "일시정지" : "재생"}</span>
                      </button>
                    ) : null
                  }
                />

                {sections.transport ? (
                  <div id="po-transport-panel" className="po-transport-body">
                    <div className="po-transport-deck">
                      <div className="po-transport-main">
                        <button
                          type="button"
                          className="po-ctrl-btn"
                          aria-label="이전 문장"
                          title="이전 문장 (← / J)"
                          onClick={() => navigateStudyLine(-1, mode === "dictation")}
                        >
                          <SkipBack size={16} />
                        </button>
                        <button
                          type="button"
                          className="po-play-btn"
                          aria-label={playing ? "일시정지" : "재생"}
                          title="재생 / 일시정지 (Space)"
                          onClick={togglePlayback}
                        >
                          {playing ? (
                            <Pause size={17} fill="currentColor" />
                          ) : (
                            <Play size={17} fill="currentColor" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="po-ctrl-btn"
                          aria-label="다음 문장"
                          title="다음 문장 (→ / K)"
                          onClick={() => navigateStudyLine(1, mode === "dictation")}
                        >
                          <SkipForward size={16} />
                        </button>
                        <button
                          type="button"
                          className="po-chip-btn"
                          onClick={replayCurrentLine}
                          title="현재 문장 처음부터 다시 듣기"
                        >
                          다시 듣기
                        </button>
                      </div>

                      <div className="po-scrubber-row">
                        <span className="po-time">{formatTime(currentTime)}</span>
                        <input
                          aria-label="재생 위치"
                          className="po-range"
                          type="range"
                          min={0}
                          max={Math.max(duration, 1)}
                          step={0.1}
                          value={Math.min(currentTime, duration || 0)}
                          onChange={(event) => seekTo(Number(event.target.value))}
                        />
                        <span className="po-time">{formatTime(duration)}</span>
                      </div>

                      <div className="po-transport-aux">
                        {mode === "listen" ? (
                          <button
                            type="button"
                            aria-pressed={loopLine}
                            className={`po-chip-btn ${loopLine ? "active" : ""}`}
                            onClick={toggleListenLoop}
                            title="현재 문장 구간 반복 (R)"
                          >
                            <RotateCcw size={13} />
                            <span>반복</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            aria-pressed={app.settings.dictationAutoRepeat}
                            className={`po-chip-btn ${app.settings.dictationAutoRepeat ? "active" : ""}`}
                            onClick={() =>
                              updateSettings({
                                dictationAutoRepeat: !app.settings.dictationAutoRepeat,
                              })
                            }
                          >
                            <RotateCcw size={13} />
                            <span>자동 반복</span>
                          </button>
                        )}

                        <button
                          type="button"
                          className={`po-chip-btn po-speed-btn ${playbackRate !== 1 ? "active" : ""}`}
                          onClick={cyclePlaybackRate}
                          title="클릭하여 재생 속도 전환 (0.75× / 1.0× / 1.25× / 1.5×)"
                          aria-label={`재생 속도 ${playbackRate}배속, 클릭하여 변경`}
                        >
                          <span>{playbackRate.toFixed(playbackRate === 0.75 || playbackRate === 1.25 ? 2 : 1)}×</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </section>

              {/* 3. Collapsible Lyric Sync Studio (Always foldable/unfoldable in place) */}
              <section className="po-section po-sync-studio" id="po-sync-panel">
                <DisclosureBar
                  label="가사 싱크 맞춤"
                  open={sections.sync}
                  summary={`전체 오프셋 ${song.syncOffsetMs >= 0 ? "+" : ""}${(song.syncOffsetMs / 1000).toFixed(1)}s`}
                  controlsId="po-sync-body"
                  onToggle={() => toggleSection("sync")}
                />
                {sections.sync ? (
                  <div id="po-sync-body" className="po-sync-body">
                    <div className="po-sync-grid">
                      <div className="po-sync-group">
                        <span className="po-sync-title">전체 싱크 미세 조정</span>
                        <div className="po-inline-btns">
                          <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => nudgeGlobalOffset(-1000)}>
                            -1.0s
                          </button>
                          <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => nudgeGlobalOffset(-200)}>
                            -0.2s
                          </button>
                          <button type="button" className="po-btn po-btn-xs po-btn-ghost" onClick={resetGlobalOffset}>
                            {song.syncOffsetMs >= 0 ? "+" : ""}
                            {(song.syncOffsetMs / 1000).toFixed(1)}s
                          </button>
                          <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => nudgeGlobalOffset(200)}>
                            +0.2s
                          </button>
                          <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => nudgeGlobalOffset(1000)}>
                            +1.0s
                          </button>
                        </div>
                      </div>

                      <div className="po-sync-group">
                        <span className="po-sync-title">현재 문장 시작 시간 지정</span>
                        <div className="po-inline-btns">
                          <input
                            aria-label="현재 문장 시작 시간"
                            className="po-input po-input-sm po-mono"
                            style={{ width: 88 }}
                            value={displayedManualStart}
                            onChange={(event) =>
                              setManualStartDraft({
                                key: manualStartKey,
                                value: event.target.value,
                              })
                            }
                            placeholder="0:12.4"
                          />
                          <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={applyManualLineStart}>
                            시간 적용
                          </button>
                          {activeIndex >= 0 ? (
                            <button
                              type="button"
                              className="po-btn po-btn-xs po-btn-primary"
                              onClick={() => alignLineToNow(activeIndex)}
                            >
                              지금 재생 위치로 맞추기
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="po-tapsync-bar">
                      {!tapSyncActive ? (
                        <div className="po-tapsync-idle">
                          <span>
                            <b>실시간 탭 싱크</b> — 영상을 틀어두고 가사가 시작될 때마다 버튼을 눌러 각 문장의 시작 시간을 직접 찍습니다.
                          </span>
                          <button
                            type="button"
                            className="po-btn po-btn-xs po-btn-secondary"
                            onClick={() => {
                              const startPos = Math.max(0, studyLineIndexes.indexOf(activeIndex));
                              setTapSyncCursor(startPos);
                              setTapSyncActive(true);
                            }}
                          >
                            현재 문장부터 탭 싱크 시작
                          </button>
                        </div>
                      ) : (
                        <div className="po-tapsync-live">
                          <div className="po-tapsync-target">
                            <span className="po-badge">
                              #{tapSyncCursor + 1} / {studyLineIndexes.length} 대기 중
                            </span>
                            <strong>{tapSyncTargetLine?.english ?? ""}</strong>
                          </div>
                          <div className="po-inline-btns">
                            <button
                              type="button"
                              className="po-btn po-btn-xs po-btn-ghost"
                              disabled={tapSyncCursor === 0}
                              onClick={() => setTapSyncCursor((c) => Math.max(0, c - 1))}
                            >
                              이전 줄
                            </button>
                            <button
                              type="button"
                              className="po-btn po-btn-sm po-btn-primary"
                              onClick={stampTapSyncLine}
                            >
                              지금 문장 시작! (M)
                            </button>
                            <button
                              type="button"
                              className="po-btn po-btn-xs po-btn-secondary"
                              onClick={() => setTapSyncActive(false)}
                            >
                              종료
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </section>

              {/* 4. Mode-Specific Study Surface */}
              {mode === "listen" ? (
                <div className="po-listen-surface">
                  {/* Sentence Header Meta */}
                  <div className="po-sentence-meta">
                    <div className="po-sentence-num">
                      <strong>
                        {activeIndex >= 0 && studyNumberByIndex.get(activeIndex)
                          ? `${String(studyNumberByIndex.get(activeIndex)).padStart(2, "0")} / ${String(
                              studyLineIndexes.length,
                            ).padStart(2, "0")}`
                          : `00 / ${String(studyLineIndexes.length).padStart(2, "0")}`}
                      </strong>
                      {activeLine ? (
                        <span>
                          {formatTime(activeLine.start)} – {formatTime(activeLine.end)}
                        </span>
                      ) : null}
                    </div>
                    {activeLine && !isNonStudyLine(activeLine.english) ? (
                      <button
                        type="button"
                        className={`po-star-btn ${activeProgress.starred ? "starred" : ""}`}
                        aria-pressed={Boolean(activeProgress.starred)}
                        onClick={() => toggleStar(activeLine.id)}
                      >
                        <Star size={14} fill={activeProgress.starred ? "currentColor" : "none"} />
                        <span>{activeProgress.starred ? "저장됨" : "문장 저장"}</span>
                      </button>
                    ) : null}
                  </div>

                  {/* 4A. Collapsible English Lyric */}
                  <section className="po-section">
                    <DisclosureBar
                      label="영어 자막"
                      open={sections.listenEnglish}
                      summary={!sections.listenEnglish ? "접힘 · 소리만으로 먼저 들어보세요" : undefined}
                      controlsId="po-listen-en"
                      onToggle={() => toggleSection("listenEnglish")}
                    />
                    {sections.listenEnglish ? (
                      <div id="po-listen-en" className="po-lyric-en-wrap">
                        <p className="po-lyric-en">
                          {activeLine && !isNonStudyLine(activeLine.english)
                            ? activeLine.english
                            : "재생 버튼을 누르면 현재 구간의 영어 문장이 표시됩니다."}
                        </p>
                      </div>
                    ) : null}
                  </section>

                  {/* 4B. Collapsible Korean Meaning (Persistent across lines — never fights clicks!) */}
                  <section className="po-section">
                    <DisclosureBar
                      label="한글 뜻"
                      open={app.settings.listenShowKorean}
                      summary={!app.settings.listenShowKorean ? "접힘 (단축키 T)" : undefined}
                      controlsId="po-listen-ko"
                      onToggle={() =>
                        updateSettings({ listenShowKorean: !app.settings.listenShowKorean })
                      }
                    />
                    {app.settings.listenShowKorean ? (
                      <div id="po-listen-ko" className="po-lyric-ko-wrap">
                        {activeLine?.korean ? (
                          <p className="po-lyric-ko">{activeLine.korean}</p>
                        ) : (
                          <p className="po-lyric-empty">
                            아직 한글 해석이 없습니다.{" "}
                            <button
                              type="button"
                              className="po-text-link"
                              onClick={() => setTranslationOpen(true)}
                            >
                              번역 추가하기
                            </button>
                          </p>
                        )}
                      </div>
                    ) : null}
                  </section>

                  {/* 4C. Collapsible Additional Study Explanation / Note (Persistent & Concise!) */}
                  <section className="po-section">
                    <DisclosureBar
                      label="추가 설명 · 표현 해설"
                      open={app.settings.listenShowNote}
                      summary={
                        !app.settings.listenShowNote
                          ? `접힘 (단축키 N${activeLine?.note ? " · 이 문장 해설 있음" : ""})`
                          : totalNotesInSong > 0
                            ? `이 곡 핵심 해설 ${totalNotesInSong}개`
                            : undefined
                      }
                      controlsId="po-listen-note"
                      onToggle={() =>
                        updateSettings({ listenShowNote: !app.settings.listenShowNote })
                      }
                    />
                    {app.settings.listenShowNote ? (
                      <div id="po-listen-note" className="po-lyric-note-wrap">
                        {activeLine?.note ? (
                          <div className="po-note-callout">
                            <p>{activeLine.note}</p>
                          </div>
                        ) : (
                          <p className="po-note-quiet">
                            이 문장은 별도의 숙어·구문 해설 없이 직관적으로 해석됩니다.
                          </p>
                        )}
                      </div>
                    ) : null}
                  </section>

                  {/* 4D. Collapsible Full Lyrics List (Folded by default to eliminate duplicate right-tab clutter!) */}
                  <section className="po-section po-script-section">
                    <DisclosureBar
                      label="전체 가사 · 문장 이동"
                      open={sections.listenScript}
                      summary={`${studyLineIndexes.length}문장${
                        starredIndexes.length ? ` · ★ ${starredIndexes.length}` : ""
                      }`}
                      controlsId="po-listen-script"
                      onToggle={() => toggleSection("listenScript")}
                      rightSlot={
                        sections.listenScript ? (
                          <div className="po-inline-btns">
                            <button
                              type="button"
                              className={`po-filter-chip ${app.settings.showTrackerKorean ? "active" : ""}`}
                              onClick={() =>
                                updateSettings({
                                  showTrackerKorean: !app.settings.showTrackerKorean,
                                })
                              }
                            >
                              해석 함께 보기
                            </button>
                            <button
                              type="button"
                              className={`po-filter-chip ${lyricFilter === "starred" ? "active" : ""}`}
                              onClick={() =>
                                setLyricFilter((v) => (v === "starred" ? "all" : "starred"))
                              }
                            >
                              ★ {starredIndexes.length || "저장"}
                            </button>
                            <button
                              type="button"
                              className={`po-filter-chip ${lyricFilter === "review" ? "active" : ""}`}
                              onClick={() =>
                                setLyricFilter((v) => (v === "review" ? "all" : "review"))
                              }
                            >
                              복습
                            </button>
                          </div>
                        ) : null
                      }
                    />

                    {sections.listenScript ? (
                      <div id="po-listen-script" className="po-script-list">
                        {visibleIndexes.map((index) => {
                          const line = song.lyrics[index];
                          if (!line) return null;
                          if (isNonStudyLine(line.english)) {
                            return lyricFilter === "all" ? (
                              <div key={line.id} className="po-script-divider">
                                <span>{sectionLabel(line.english)}</span>
                              </div>
                            ) : null;
                          }
                          const progress = song.progress.lineProgress[line.id];
                          const isActive = index === activeIndex;
                          return (
                            <div
                              key={line.id}
                              ref={isActive ? activeLyricRowRef : undefined}
                              className={`po-script-row ${isActive ? "active" : ""}`}
                            >
                              <button
                                type="button"
                                className="po-script-jump"
                                aria-current={isActive ? "true" : undefined}
                                onClick={() => {
                                  if (loopLine) setListenLoopIndex(index);
                                  seekLine(index, loopLine ? LOOP_LEAD_IN_SECONDS : 0);
                                }}
                              >
                                <span className="po-script-idx">
                                  {String(studyNumberByIndex.get(index) ?? 0).padStart(2, "0")}
                                </span>
                                <span className="po-script-text">
                                  <b>{line.english}</b>
                                  {app.settings.showTrackerKorean && line.korean ? (
                                    <small>{line.korean}</small>
                                  ) : null}
                                  {app.settings.showTrackerKorean && line.note ? (
                                    <em className="po-script-note">{line.note}</em>
                                  ) : null}
                                </span>
                              </button>
                              <div className="po-script-row-tools">
                                <button
                                  type="button"
                                  className={`po-row-icon ${progress?.starred ? "starred" : ""}`}
                                  title="문장 저장"
                                  aria-pressed={Boolean(progress?.starred)}
                                  onClick={() => toggleStar(line.id)}
                                >
                                  <Star
                                    size={14}
                                    fill={progress?.starred ? "currentColor" : "none"}
                                  />
                                </button>
                                <button
                                  type="button"
                                  className="po-row-icon"
                                  title="이 문장부터 현재 재생 위치에 싱크 맞추기"
                                  onClick={() => alignLineToNow(index)}
                                >
                                  <Clock3 size={14} />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                        {lyricFilter !== "all" && !visibleIndexes.length ? (
                          <p className="po-empty-inline">해당 조건의 문장이 아직 없습니다.</p>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                </div>
              ) : (
                /* DICTATION MODE — Centered, Focused Cloze Workspace */
                <div className="po-dictation-surface">
                  <div className="po-sentence-meta">
                    <div className="po-sentence-num">
                      <strong>
                        {String(studyNumberByIndex.get(activeIndex) ?? 0).padStart(2, "0")} /{" "}
                        {String(studyLineIndexes.length).padStart(2, "0")}
                      </strong>
                      <span>
                        {activeCorrectCount}/{activeWords.length} 어절 정답 · 전체 {completedCount}/
                        {studyLineIndexes.length} 문장 완료
                      </span>
                    </div>
                    {activeLine ? (
                      <button
                        type="button"
                        className={`po-star-btn ${activeProgress.starred ? "starred" : ""}`}
                        aria-pressed={Boolean(activeProgress.starred)}
                        onClick={() => toggleStar(activeLine.id)}
                      >
                        <Star size={14} fill={activeProgress.starred ? "currentColor" : "none"} />
                        <span>{activeProgress.starred ? "저장됨" : "저장"}</span>
                      </button>
                    ) : null}
                  </div>

                  <div
                    className="po-progress-track"
                    role="progressbar"
                    aria-label="현재 문장 정답률"
                    aria-valuenow={activeCorrectCount}
                    aria-valuemin={0}
                    aria-valuemax={Math.max(1, activeWords.length)}
                  >
                    <span
                      style={{
                        width: `${
                          activeWords.length ? (activeCorrectCount / activeWords.length) * 100 : 0
                        }%`,
                      }}
                    />
                  </div>

                  {/* Dictation Section A: Collapsible Korean Meaning Hint */}
                  <section className="po-section">
                    <DisclosureBar
                      label="한글 뜻 힌트"
                      open={sections.dictationHint}
                      summary={!sections.dictationHint ? "클릭하여 해석 힌트 보기" : undefined}
                      controlsId="po-dict-hint"
                      onToggle={() => toggleSection("dictationHint")}
                    />
                    {sections.dictationHint ? (
                      <div id="po-dict-hint" className="po-dict-hint-box">
                        <p>{activeLine?.korean || "준비된 한글 번역이 없습니다."}</p>
                      </div>
                    ) : null}
                  </section>

                  {/* Dictation Section B: Collapsible Centered Word-by-Word Cloze Blanks */}
                  <section className="po-section">
                    <DisclosureBar
                      label="받아쓰기 빈칸"
                      open={sections.dictationCloze}
                      summary={`시도 ${activeProgress.attempts}회 · 최고 ${activeProgress.bestScore}%`}
                      controlsId="po-dict-cloze"
                      onToggle={() => toggleSection("dictationCloze")}
                    />

                    {sections.dictationCloze && activeLine ? (
                      <div id="po-dict-cloze" className="po-cloze-stage">
                        <div className="po-cloze-well">
                          {activeWords.map((word, wordIndex) => {
                            const result = activeProgress.wordResults?.[wordIndex] ?? null;
                            const draft = activeProgress.wordDrafts?.[wordIndex] ?? "";
                            const answer = dictationAnswer(word);
                            const displayed =
                              activeProgress.revealed && result !== "correct" ? answer : draft;

                            return (
                              <div
                                key={`${activeLine.id}-${wordIndex}`}
                                className={`po-word-slot ${result ?? ""} ${
                                  activeProgress.revealed ? "revealed" : ""
                                }`}
                              >
                                <span className="po-word-grid">
                                  <span aria-hidden="true" className="po-word-probe">
                                    {Array.from(word).map((ch, chIdx) =>
                                      isDictationCharacter(ch) ? (
                                        <span key={`${ch}-${chIdx}`} className="po-probe-char">
                                          {ch}
                                        </span>
                                      ) : (
                                        <span key={`${ch}-${chIdx}`} className="po-probe-punct">
                                          {ch}
                                        </span>
                                      ),
                                    )}
                                  </span>
                                  <input
                                    ref={(el) => {
                                      wordInputRefs.current[wordIndex] = el;
                                    }}
                                    aria-label={`${wordIndex + 1}번째 단어, ${answer.length}글자`}
                                    value={displayed}
                                    readOnly={Boolean(activeProgress.revealed)}
                                    maxLength={Math.max(answer.length + 1, 2)}
                                    inputMode="text"
                                    autoComplete="off"
                                    autoCorrect="off"
                                    autoCapitalize="none"
                                    enterKeyHint={
                                      wordIndex === activeWords.length - 1 ? "done" : "next"
                                    }
                                    spellCheck={false}
                                    onChange={(event) => {
                                      const raw = event.target.value;
                                      const cleaned = sanitizeWordDraft(raw).slice(
                                        0,
                                        Math.max(answer.length, 1),
                                      );
                                      // Support mobile virtual keyboard Spacebar advancing & checking
                                      if (raw.endsWith(" ")) {
                                        setWordDraft(wordIndex, cleaned);
                                        if (cleaned) checkWord(wordIndex, cleaned);
                                        else deferWord(wordIndex);
                                        if (wordIndex < activeWords.length - 1) {
                                          focusWord(wordIndex + 1);
                                        }
                                        return;
                                      }
                                      setWordDraft(wordIndex, cleaned);
                                    }}
                                    onKeyDown={(event) => {
                                      if (event.nativeEvent.isComposing) return;
                                      if (
                                        [
                                          " ",
                                          "Enter",
                                          "ArrowLeft",
                                          "ArrowRight",
                                          "ArrowUp",
                                          "ArrowDown",
                                        ].includes(event.key)
                                      ) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                      }
                                      if (event.key === "ArrowLeft") {
                                        focusWord(Math.max(0, wordIndex - 1));
                                      } else if (event.key === "ArrowRight") {
                                        focusWord(Math.min(activeWords.length - 1, wordIndex + 1));
                                      } else if (event.key === "ArrowUp") {
                                        navigateStudyLine(-1, true);
                                      } else if (event.key === "ArrowDown") {
                                        navigateStudyLine(1, true);
                                      } else if (event.key === "Backspace" && !displayed && wordIndex > 0) {
                                        event.preventDefault();
                                        focusWord(wordIndex - 1);
                                      } else if (event.key === " " || event.key === "Enter") {
                                        const draftValue = sanitizeWordDraft(
                                          event.currentTarget.value,
                                        ).slice(0, Math.max(answer.length, 1));
                                        const completed = draftValue
                                          ? checkWord(wordIndex, draftValue)
                                          : (deferWord(wordIndex), false);
                                        if (event.key === "Enter" || event.key === " ") {
                                          if (wordIndex < activeWords.length - 1) {
                                            focusWord(wordIndex + 1);
                                          } else if (
                                            event.key === "Enter" &&
                                            app.settings.autoAdvance &&
                                            (completed || activeWordsCompleted)
                                          ) {
                                            navigateStudyLine(1, true);
                                          }
                                        }
                                      }
                                    }}
                                  />
                                </span>
                                <small className="po-word-len" aria-hidden="true">
                                  {result === "correct" ? "✓" : answer.length}
                                </small>
                              </div>
                            );
                          })}
                        </div>

                        <div className="po-cloze-actions">
                          <button
                            type="button"
                            className="po-btn po-btn-primary"
                            onClick={checkAllWords}
                            disabled={Boolean(activeProgress.revealed) || !activeWords.length}
                          >
                            <Check size={15} />
                            <span>채점하기</span>
                          </button>

                          <button
                            type="button"
                            className="po-btn po-btn-secondary"
                            onClick={revealAnswer}
                            disabled={Boolean(activeProgress.revealed)}
                          >
                            <Eye size={15} />
                            <span>{activeProgress.revealed ? "정답 공개됨" : "정답 확인"}</span>
                          </button>

                          <button
                            type="button"
                            className="po-btn po-btn-ghost"
                            onClick={resetCurrentDictationLine}
                          >
                            다시 쓰기
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </section>

                  {/* Dictation Section C: Collapsible Answer & Study Note Explanation */}
                  {(activeProgress.completed || activeProgress.revealed) && activeLine ? (
                    <section className="po-section">
                      <DisclosureBar
                        label="정답 문장 · 표현 해설"
                        open={sections.dictationAnswer}
                        controlsId="po-dict-answer"
                        onToggle={() => toggleSection("dictationAnswer")}
                      />
                      {sections.dictationAnswer ? (
                        <div id="po-dict-answer" className="po-dict-answer-box">
                          <p className="po-dict-full-en">{activeLine.english}</p>
                          {activeLine.korean ? (
                            <p className="po-dict-full-ko">{activeLine.korean}</p>
                          ) : null}
                          {activeLine.note ? (
                            <div className="po-note-callout">
                              <p>{activeLine.note}</p>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </section>
                  ) : null}

                  {/* Dictation Section D: Collapsible Practice Sentence List */}
                  <section className="po-section po-script-section">
                    <DisclosureBar
                      label="연습 문장 목록"
                      open={sections.dictationList}
                      summary={`${completedCount}/${studyLineIndexes.length} 완료`}
                      controlsId="po-dict-list"
                      onToggle={() => toggleSection("dictationList")}
                      rightSlot={
                        sections.dictationList ? (
                          <div className="po-inline-btns">
                            <button
                              type="button"
                              className={`po-filter-chip ${lyricFilter === "starred" ? "active" : ""}`}
                              onClick={() =>
                                setLyricFilter((v) => (v === "starred" ? "all" : "starred"))
                              }
                            >
                              ★ {starredIndexes.length || "저장"}
                            </button>
                            <button
                              type="button"
                              className={`po-filter-chip ${lyricFilter === "review" ? "active" : ""}`}
                              onClick={() =>
                                setLyricFilter((v) => (v === "review" ? "all" : "review"))
                              }
                            >
                              복습
                            </button>
                          </div>
                        ) : null
                      }
                    />

                    {sections.dictationList ? (
                      <div id="po-dict-list" className="po-script-list">
                        {visibleIndexes.map((index) => {
                          const line = song.lyrics[index];
                          if (!line || isNonStudyLine(line.english)) return null;
                          const progress = song.progress.lineProgress[line.id];
                          const isActive = index === activeIndex;
                          return (
                            <div
                              key={line.id}
                              ref={isActive ? activeLyricRowRef : undefined}
                              className={`po-script-row ${isActive ? "active" : ""}`}
                            >
                              <button
                                type="button"
                                className="po-script-jump"
                                aria-current={isActive ? "true" : undefined}
                                onClick={() => {
                                  setDictationLineIndex(index);
                                  seekLine(index, 0);
                                }}
                              >
                                <span className="po-script-idx">
                                  {String(studyNumberByIndex.get(index) ?? 0).padStart(2, "0")}
                                </span>
                                <span className="po-script-text">
                                  <b>{line.korean || "번역 미준비 문장"}</b>
                                </span>
                                <span className="po-script-score">
                                  {progress?.completed ? (
                                    <Check size={14} />
                                  ) : (
                                    `${progress?.bestScore ?? 0}%`
                                  )}
                                </span>
                              </button>
                              <div className="po-script-row-tools">
                                <button
                                  type="button"
                                  className={`po-row-icon ${progress?.starred ? "starred" : ""}`}
                                  title="문장 저장"
                                  aria-pressed={Boolean(progress?.starred)}
                                  onClick={() => toggleStar(line.id)}
                                >
                                  <Star
                                    size={14}
                                    fill={progress?.starred ? "currentColor" : "none"}
                                  />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                        {lyricFilter !== "all" && !visibleIndexes.length ? (
                          <p className="po-empty-inline">해당 조건의 연습 문장이 없습니다.</p>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                </div>
              )}
            </div>
          ) : (
            <div className="po-empty-stage">
              <h2>학습할 곡을 추가해주세요</h2>
              <p>YouTube 주소 하나로 가사를 자동 매칭하거나, PC에서 공유한 JSON을 붙여넣어 바로 시작할 수 있습니다.</p>
              <div className="po-inline-btns">
                <button
                  type="button"
                  className="po-btn po-btn-primary"
                  onClick={() => setAddModalTab("youtube")}
                >
                  <Plus size={15} /> YouTube로 곡 추가
                </button>
                <button
                  type="button"
                  className="po-btn po-btn-secondary"
                  onClick={() => setAddModalTab("json")}
                >
                  JSON 붙여넣기
                </button>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Dialogs */}
      {addModalTab !== null ? (
        <AddSongDialog
          initialTab={addModalTab}
          existingSongs={app.songs}
          maxSongs={app.settings.maxSongs}
          onClose={() => setAddModalTab(null)}
          onAdd={handleAddOrImportSong}
        />
      ) : null}

      {shareOpen && song ? (
        <ShareSongDialog
          song={song}
          onClose={() => setShareOpen(false)}
          onCopied={() => showToast("학습 JSON을 클립보드에 복사했습니다.", "success")}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsDialog
          app={app}
          onChange={setApp}
          onClose={() => setSettingsOpen(false)}
          onNotify={showToast}
        />
      ) : null}

      {translationOpen && song ? (
        <TranslationImportDialog
          song={song}
          onClose={() => setTranslationOpen(false)}
          onApply={(translated) => {
            updateSong(song.id, (value) => ({
              ...value,
              lyrics: value.lyrics.map((line, index) => ({
                ...line,
                korean: translated[index].korean,
                note: translated[index].note,
              })),
            }));
            setTranslationOpen(false);
            showToast("번역과 표현 해설을 적용했습니다.", "success");
          }}
        />
      ) : null}

      {toast ? (
        <div role="status" className={`po-toast ${toast.tone ?? "normal"}`}>
          {toast.tone === "success" ? (
            <CircleCheck size={15} />
          ) : toast.tone === "error" ? (
            <AlertCircle size={15} />
          ) : null}
          <span>{toast.message}</span>
        </div>
      ) : null}
    </div>
  );
}
