"use client";

import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Link2,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  requestLyricMergeSuggestions,
  resolveYouTubeWithMetadata,
  type YouTubeResolved,
} from "@/lib/ai-client";
import { parseLrc } from "@/lib/lrc";
import { mergeLyricLines } from "@/lib/lyric-merge";
import {
  buildExternalSongCreationPrompt,
  buildMaterializedSong,
  extractYouTubeVideoId,
  formatEditableTime,
  parseSharedSongJson,
  parseTimeInput,
} from "@/lib/song-share";
import type { Song } from "@/lib/types";

type GenieResult = { id: string; title: string; artist: string };
type AddTab = "youtube" | "json";

function genieScore(video: YouTubeResolved, result: GenieResult) {
  const clean = (value: string) =>
    value
      .toLowerCase()
      .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
      .replace(/official|video|audio|lyrics?|mv|music/g, " ")
      .replace(/[^a-z0-9가-힣]+/g, " ")
      .trim();
  const tokens = (value: string) => new Set(clean(value).split(/\s+/).filter(Boolean));
  const source = tokens(`${video.artist} ${video.title}`);
  const target = tokens(`${result.artist} ${result.title}`);
  let score = 0;
  target.forEach((token) => {
    if (source.has(token)) score += token.length > 2 ? 3 : 1;
  });
  return score;
}

type Props = {
  initialTab?: AddTab;
  existingSongs: Song[];
  maxSongs: number;
  onClose: () => void;
  onAdd: (song: Song, options: { translateAfter: boolean; replaceSongId?: string }) => boolean;
};

export function AddSongDialog({
  initialTab = "youtube",
  existingSongs,
  maxSongs,
  onClose,
  onAdd,
}: Props) {
  const [tab, setTab] = useState<AddTab>(initialTab);

  // Tab 1: YouTube + Genie / LRC state
  const [videoInput, setVideoInput] = useState("");
  const [video, setVideo] = useState<YouTubeResolved | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [genieQuery, setGenieQuery] = useState("");
  const [genieResults, setGenieResults] = useState<GenieResult[]>([]);
  const [genieId, setGenieId] = useState("");
  const [lrc, setLrc] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [mergeBeforeAdd, setMergeBeforeAdd] = useState(true);
  const [translateAfter, setTranslateAfter] = useState(true);
  const [firstStartOverride, setFirstStartOverride] = useState("");

  // Tab 2: JSON Share / Paste state
  const [jsonInput, setJsonInput] = useState("");
  const [jsonYoutubeInput, setJsonYoutubeInput] = useState("");
  const [jsonResolvedVideo, setJsonResolvedVideo] = useState<YouTubeResolved | null>(null);
  const [jsonTitleOverride, setJsonTitleOverride] = useState("");
  const [jsonArtistOverride, setJsonArtistOverride] = useState("");
  const [jsonFirstStart, setJsonFirstStart] = useState("");
  const [jsonStepSeconds, setJsonStepSeconds] = useState("4.2");
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [promptHelpOpen, setPromptHelpOpen] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const jsonFileRef = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const full = existingSongs.length >= maxSongs;

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const parsedJson = useMemo(() => {
    if (!jsonInput.trim()) return { data: null, parseError: "" };
    try {
      const data = parseSharedSongJson(jsonInput);
      return { data, parseError: "" };
    } catch (caught) {
      return {
        data: null,
        parseError: caught instanceof Error ? caught.message : "JSON 형식을 확인해주세요.",
      };
    }
  }, [jsonInput]);

  const applyJsonInput = (nextRaw: string) => {
    setJsonInput(nextRaw);
    if (!nextRaw.trim()) return;
    try {
      const data = parseSharedSongJson(nextRaw);
      setJsonTitleOverride(data.title);
      setJsonArtistOverride(data.artist);
      if (data.videoId) {
        setJsonYoutubeInput(`https://youtu.be/${data.videoId}`);
        setJsonResolvedVideo(null);
      }
      if (data.lyrics[0]) {
        setJsonFirstStart(formatEditableTime(data.lyrics[0].start));
      }
    } catch {
      // Parse error is already surfaced cleanly via parsedJson.parseError
    }
  };

  const effectiveJsonVideoId = useMemo(() => {
    return (
      jsonResolvedVideo?.videoId ??
      extractYouTubeVideoId(jsonYoutubeInput) ??
      parsedJson.data?.videoId
    );
  }, [jsonResolvedVideo?.videoId, jsonYoutubeInput, parsedJson.data?.videoId]);

  const matchingExistingSong = useMemo(() => {
    if (!parsedJson.data) return undefined;
    return existingSongs.find((item) => {
      if (effectiveJsonVideoId && item.videoId && item.videoId === effectiveJsonVideoId) return true;
      const targetTitle = (jsonTitleOverride || parsedJson.data?.title || "").trim().toLowerCase();
      const targetArtist = (jsonArtistOverride || parsedJson.data?.artist || "").trim().toLowerCase();
      return (
        item.id !== "popover-demo" &&
        Boolean(targetTitle) &&
        item.title.trim().toLowerCase() === targetTitle &&
        item.artist.trim().toLowerCase() === targetArtist
      );
    });
  }, [effectiveJsonVideoId, existingSongs, jsonArtistOverride, jsonTitleOverride, parsedJson.data]);

  const fetchGenieLyrics = async (result: GenieResult) => {
    const response = await fetch("/api/genie/lyrics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ songId: result.id }),
    });
    const data = (await response.json()) as { lrc?: string; error?: string };
    if (!response.ok || !data.lrc) {
      throw new Error(data.error ?? "동기화 가사를 가져오지 못했습니다.");
    }
    setLrc(data.lrc);
    setGenieId(result.id);
    setTitle(result.title || title);
    setArtist(result.artist || artist);
  };

  const resolveQuickYouTube = async () => {
    if (!videoInput.trim()) return;
    setBusy("quick");
    setError("");
    try {
      const resolved = await resolveYouTubeWithMetadata(videoInput.trim());
      setVideo(resolved);
      setTitle(resolved.title);
      setArtist(resolved.artist);
      const query = resolved.searchQuery || `${resolved.artist} ${resolved.title}`;
      setGenieQuery(query);

      const searchResponse = await fetch("/api/genie/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      const searchData = (await searchResponse.json()) as { results?: GenieResult[]; error?: string };
      if (!searchResponse.ok || !searchData.results?.length) {
        setAdvancedOpen(true);
        throw new Error(searchData.error ?? "가사를 자동 매칭하지 못했습니다. 아래 세부 설정에서 검색하거나 LRC를 붙여넣어 주세요.");
      }
      const best = [...searchData.results].sort((a, b) => genieScore(resolved, b) - genieScore(resolved, a))[0];
      setGenieResults(searchData.results.slice(0, 5));
      await fetchGenieLyrics(best);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "영상 및 가사 준비에 실패했습니다.");
    } finally {
      setBusy("");
    }
  };

  const searchGenieManual = async () => {
    if (!genieQuery.trim()) return;
    setBusy("genie");
    setError("");
    try {
      const response = await fetch("/api/genie/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: genieQuery }),
      });
      const data = (await response.json()) as { results?: GenieResult[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Genie 검색에 실패했습니다.");
      setGenieResults(data.results ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Genie 검색에 실패했습니다.");
    } finally {
      setBusy("");
    }
  };

  const submitYouTubeSong = async () => {
    setError("");
    if (full) {
      setError("보관함이 가득 찼습니다. 설정에서 한도를 늘리거나 기존 곡을 정리해주세요.");
      return;
    }
    if (!video) {
      setError("먼저 YouTube URL을 입력하고 가져오기를 눌러주세요.");
      return;
    }
    const parsedLines = parseLrc(lrc);
    if (!parsedLines.length) {
      setError("가사를 선택하거나 LRC/텍스트 가사를 입력해주세요.");
      return;
    }

    setBusy("submit-yt");
    try {
      let lyrics = parsedLines;
      let originalLyrics: Song["originalLyrics"];

      if (mergeBeforeAdd && parsedLines.length > 1) {
        const suggestions = await requestLyricMergeSuggestions({
          title: title || video.title,
          artist: artist || video.artist,
          lyrics: parsedLines,
        });
        const merged = mergeLyricLines(parsedLines, suggestions);
        lyrics = merged.lyrics;
        if (merged.mergedGroups.length) {
          originalLyrics = parsedLines.map((line) => ({ ...line }));
        }
      }

      const customFirstStart = parseTimeInput(firstStartOverride);
      if (customFirstStart !== null && lyrics.length > 0) {
        const delta = customFirstStart - lyrics[0].start;
        lyrics = lyrics.map((line) => ({
          ...line,
          start: Math.max(0, Math.round((line.start + delta) * 1000) / 1000),
          end: Math.max(0.4, Math.round((line.end + delta) * 1000) / 1000),
        }));
      }

      const now = Date.now();
      onAdd(
        {
          id: crypto.randomUUID(),
          title: title.trim() || video.title,
          artist: artist.trim() || video.artist,
          videoId: video.videoId,
          thumbnail: video.thumbnail,
          duration: lyrics.at(-1)?.end ?? 240,
          source: genieId ? "genie" : "manual",
          genieId: genieId || undefined,
          lyrics,
          originalLyrics,
          syncOffsetMs: 0,
          createdAt: now,
          progress: { position: 0, activeLine: 0, lineProgress: {}, lastStudiedAt: now },
        },
        { translateAfter },
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "곡 추가에 실패했습니다.");
    } finally {
      setBusy("");
    }
  };

  const pasteFromClipboard = async () => {
    setError("");
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setError("클립보드가 비어 있습니다. 아래 입력칸에 직접 길게 눌러 붙여넣어 주세요.");
        return;
      }
      applyJsonInput(text);
    } catch {
      setError("브라우저 권한상 자동 읽기가 제한되었습니다. 입력칸을 눌러 직접 붙여넣어 주세요.");
    }
  };

  const resolveJsonYouTube = async () => {
    if (!jsonYoutubeInput.trim()) return;
    setBusy("json-yt");
    setError("");
    try {
      const resolved = await resolveYouTubeWithMetadata(jsonYoutubeInput.trim());
      setJsonResolvedVideo(resolved);
      if (!jsonTitleOverride.trim() || jsonTitleOverride === "가져온 학습 곡") {
        setJsonTitleOverride(resolved.title);
      }
      if (!jsonArtistOverride.trim() || jsonArtistOverride === "Unknown Artist") {
        setJsonArtistOverride(resolved.artist);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "YouTube 링크를 확인하지 못했습니다.");
    } finally {
      setBusy("");
    }
  };

  const submitJsonSong = () => {
    setError("");
    const data = parsedJson.data;
    if (!data) {
      setError(parsedJson.parseError || "먼저 공유받은 JSON을 붙여넣어 주세요.");
      return;
    }

    const willReplaceId = matchingExistingSong && replaceExisting ? matchingExistingSong.id : undefined;
    if (!willReplaceId && full) {
      setError("보관함이 가득 찼습니다. 설정에서 보관함 한도를 늘려주세요.");
      return;
    }

    const parsedFirst = parseTimeInput(jsonFirstStart);
    const currentFirst = data.lyrics[0]?.start ?? 0;
    const shouldReanchor =
      parsedFirst !== null && (Math.abs(parsedFirst - currentFirst) > 0.05 || !data.hasTimestamps);
    const stepNum = Math.max(1, Number(jsonStepSeconds) || 4.2);

    const nextSong = buildMaterializedSong(data, {
      videoId: effectiveJsonVideoId,
      title: jsonTitleOverride,
      artist: jsonArtistOverride,
      thumbnail: jsonResolvedVideo?.thumbnail,
      firstLineStart: shouldReanchor ? parsedFirst : null,
      stepSeconds: stepNum,
    });

    onAdd(nextSong, { translateAfter: false, replaceSongId: willReplaceId });
  };

  const copyExternalPrompt = async () => {
    await navigator.clipboard.writeText(buildExternalSongCreationPrompt());
    setPromptCopied(true);
    window.setTimeout(() => setPromptCopied(false), 1800);
  };

  return (
    <div
      className="po-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <div className="po-modal po-modal-lg" role="dialog" aria-modal="true" aria-labelledby="add-song-title">
        <div className="po-modal-header">
          <div>
            <h2 id="add-song-title">곡 추가</h2>
            <p>YouTube 주소로 새로 만들거나, PC에서 공유한 학습 JSON을 그대로 붙여넣어 시작합니다.</p>
          </div>
          <button type="button" className="po-icon-btn" aria-label="닫기" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="po-tab-bar" role="tablist" aria-label="곡 추가 방식">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "youtube"}
            className={`po-tab ${tab === "youtube" ? "active" : ""}`}
            onClick={() => {
              setTab("youtube");
              setError("");
            }}
          >
            <Link2 size={15} />
            YouTube + 가사 매칭
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "json"}
            className={`po-tab ${tab === "json" ? "active" : ""}`}
            onClick={() => {
              setTab("json");
              setError("");
            }}
          >
            <ClipboardPaste size={15} />
            JSON 붙여넣기 (PC·모바일 공유)
          </button>
        </div>

        <div className="po-modal-body">
          {full && !(tab === "json" && matchingExistingSong && replaceExisting) ? (
            <div className="po-alert po-alert-error">
              <AlertCircle size={16} />
              <span>보관함이 가득 찼습니다 ({existingSongs.length}/{maxSongs}). 설정에서 저장 한도를 늘려주세요.</span>
            </div>
          ) : null}

          {tab === "youtube" ? (
            <div className="po-stack">
              <div className="po-field-block">
                <label htmlFor="yt-url-input">YouTube 영상 링크</label>
                <div className="po-input-group">
                  <input
                    id="yt-url-input"
                    className="po-input"
                    autoFocus
                    value={videoInput}
                    onChange={(event) => setVideoInput(event.target.value)}
                    placeholder="https://www.youtube.com/watch?v=... 또는 youtu.be/..."
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void resolveQuickYouTube();
                    }}
                  />
                  <button
                    type="button"
                    className="po-btn po-btn-primary"
                    onClick={() => void resolveQuickYouTube()}
                    disabled={!videoInput.trim() || Boolean(busy)}
                  >
                    {busy === "quick" ? <Loader2 className="po-spin" size={15} /> : null}
                    가져오기
                  </button>
                </div>
              </div>

              {video ? (
                <div className="po-media-preview">
                  <span className="po-media-thumb" style={{ backgroundImage: `url(${video.thumbnail})` }} />
                  <div className="po-media-info">
                    <strong>{title || video.title}</strong>
                    <span>{artist || video.artist}</span>
                    <small className={lrc ? "po-status-ok" : "po-status-warn"}>
                      {lrc ? `${parseLrc(lrc).length}줄 가사 준비 완료` : "가사 매칭 필요 — 아래 세부 설정에서 선택해주세요"}
                    </small>
                  </div>
                  {lrc ? <Check size={18} className="po-status-ok" /> : null}
                </div>
              ) : null}

              <div className="po-stack-tight">
                <label className="po-checkbox-row">
                  <input
                    type="checkbox"
                    checked={mergeBeforeAdd}
                    onChange={(event) => setMergeBeforeAdd(event.target.checked)}
                  />
                  <span>
                    <b>듣기·받아쓰기 좋은 문장 단위로 자동 병합</b>
                    <small>짧게 끊긴 싱크 가사를 자연스러운 영어 구절 단위로 묶습니다.</small>
                  </span>
                </label>
                <label className="po-checkbox-row">
                  <input
                    type="checkbox"
                    checked={translateAfter}
                    onChange={(event) => setTranslateAfter(event.target.checked)}
                  />
                  <span>
                    <b>추가 후 한글 해석 및 핵심 표현 노트 자동 생성</b>
                    <small>OpenAI 설정 키가 있으면 즉시 문맥 번역과 꼭 필요한 표현 해설만 준비합니다.</small>
                  </span>
                </label>
              </div>

              <div className="po-inline-disclosure">
                <button
                  type="button"
                  className="po-disclosure-trigger"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((value) => !value)}
                >
                  <ChevronRight size={15} className="po-chevron" />
                  <span>세부 설정 (곡 정보 · Genie 가사 검색 · LRC 직접 입력 · 시작 싱크)</span>
                </button>

                {advancedOpen ? (
                  <div className="po-disclosure-panel po-stack">
                    <div className="po-grid-2">
                      <div className="po-field-block">
                        <label htmlFor="song-title-field">곡명</label>
                        <input
                          id="song-title-field"
                          className="po-input"
                          value={title}
                          onChange={(event) => setTitle(event.target.value)}
                        />
                      </div>
                      <div className="po-field-block">
                        <label htmlFor="song-artist-field">아티스트</label>
                        <input
                          id="song-artist-field"
                          className="po-input"
                          value={artist}
                          onChange={(event) => setArtist(event.target.value)}
                        />
                      </div>
                    </div>

                    <div className="po-field-block">
                      <label htmlFor="genie-search-field">Genie 싱크 가사 검색</label>
                      <div className="po-input-group">
                        <input
                          id="genie-search-field"
                          className="po-input"
                          value={genieQuery}
                          onChange={(event) => setGenieQuery(event.target.value)}
                          placeholder="아티스트 곡명"
                          onKeyDown={(event) => {
                            if (event.key === "Enter") void searchGenieManual();
                          }}
                        />
                        <button
                          type="button"
                          className="po-btn po-btn-secondary"
                          onClick={() => void searchGenieManual()}
                          disabled={busy === "genie"}
                        >
                          {busy === "genie" ? <Loader2 className="po-spin" size={15} /> : <Search size={15} />}
                          검색
                        </button>
                      </div>
                      {genieResults.length > 0 ? (
                        <div className="po-result-list">
                          {genieResults.map((result) => (
                            <button
                              key={result.id}
                              type="button"
                              className={`po-result-item ${genieId === result.id ? "selected" : ""}`}
                              onClick={() => void fetchGenieLyrics(result)}
                            >
                              <span>
                                <b>{result.title}</b>
                                <small>{result.artist}</small>
                              </span>
                              <em>{genieId === result.id ? "선택됨" : "가사 적용"}</em>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="po-field-block">
                      <label htmlFor="lrc-textarea">LRC 또는 줄바꿈 가사 직접 입력</label>
                      <textarea
                        id="lrc-textarea"
                        className="po-textarea po-mono"
                        rows={5}
                        value={lrc}
                        onChange={(event) => setLrc(event.target.value)}
                        placeholder="[00:12.40] I left the window open for the morning"
                      />
                    </div>

                    <div className="po-field-block">
                      <label htmlFor="yt-first-start">첫 가사 시작 시점 지정 (선택 · 뮤직비디오 인트로 보정)</label>
                      <input
                        id="yt-first-start"
                        className="po-input"
                        value={firstStartOverride}
                        onChange={(event) => setFirstStartOverride(event.target.value)}
                        placeholder="비워두면 LRC 원본 시간 사용 (예: 0:14.5 또는 14.5)"
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="po-stack">
              <div className="po-field-block">
                <div className="po-field-label-row">
                  <label htmlFor="json-paste-area">공유받은 학습 JSON</label>
                  <div className="po-inline-btns">
                    <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => void pasteFromClipboard()}>
                      <ClipboardPaste size={13} /> 클립보드 붙여넣기
                    </button>
                    <button type="button" className="po-btn po-btn-xs po-btn-ghost" onClick={() => jsonFileRef.current?.click()}>
                      <Upload size={13} /> JSON 파일 선택
                    </button>
                    <input
                      ref={jsonFileRef}
                      hidden
                      type="file"
                      accept="application/json,.json"
                      onChange={async (event) => {
                        const file = event.target.files?.[0];
                        if (file) applyJsonInput(await file.text());
                        event.currentTarget.value = "";
                      }}
                    />
                  </div>
                </div>
                <textarea
                  id="json-paste-area"
                  className="po-textarea po-mono"
                  rows={6}
                  autoFocus
                  value={jsonInput}
                  onChange={(event) => applyJsonInput(event.target.value)}
                  placeholder='PC의 Popover [공유] 버튼에서 복사한 JSON이나 AI로 생성한 학습 JSON을 여기에 붙여넣으세요.'
                />
              </div>

              {jsonInput.trim() && parsedJson.parseError ? (
                <div className="po-alert po-alert-error">
                  <AlertCircle size={15} />
                  <span>{parsedJson.parseError}</span>
                </div>
              ) : null}

              {parsedJson.data ? (
                <div className="po-json-preview-card po-stack">
                  <div className="po-share-summary">
                    <div className="po-share-meta">
                      <strong>{jsonTitleOverride || parsedJson.data.title}</strong>
                      <span>{jsonArtistOverride || parsedJson.data.artist}</span>
                    </div>
                    <div className="po-badge-row">
                      <span className="po-badge">{parsedJson.data.lyrics.length}문장</span>
                      <span className="po-badge">
                        번역 {parsedJson.data.lyrics.filter((line) => line.korean).length}개
                      </span>
                      <span className="po-badge">
                        해설 {parsedJson.data.lyrics.filter((line) => line.note).length}개
                      </span>
                      <span className="po-badge">
                        {parsedJson.data.hasTimestamps ? "타임스탬프 포함됨" : "시간 미지정 (아래에서 시작 시간 설정)"}
                      </span>
                    </div>
                  </div>

                  <div className="po-field-block">
                    <label htmlFor="json-yt-url">YouTube 링크 (JSON에 포함되어 있으면 자동 입력되며 변경 가능)</label>
                    <div className="po-input-group">
                      <input
                        id="json-yt-url"
                        className="po-input"
                        value={jsonYoutubeInput}
                        onChange={(event) => {
                          setJsonYoutubeInput(event.target.value);
                          setJsonResolvedVideo(null);
                        }}
                        placeholder="https://www.youtube.com/watch?v=... (유튜브 링크만 있으면 바로 재생됩니다)"
                      />
                      <button
                        type="button"
                        className="po-btn po-btn-secondary"
                        onClick={() => void resolveJsonYouTube()}
                        disabled={!jsonYoutubeInput.trim() || busy === "json-yt"}
                      >
                        {busy === "json-yt" ? <Loader2 className="po-spin" size={14} /> : null}
                        링크 확인
                      </button>
                    </div>
                  </div>

                  <div className="po-grid-2">
                    <div className="po-field-block">
                      <label htmlFor="json-first-start">첫 가사 시작 시점 (분:초 또는 초)</label>
                      <input
                        id="json-first-start"
                        className="po-input"
                        value={jsonFirstStart}
                        onChange={(event) => setJsonFirstStart(event.target.value)}
                        placeholder="예: 0:12.5"
                      />
                      <small className="po-field-hint">
                        {parsedJson.data.hasTimestamps
                          ? "변경하면 첫 문장 시작 시간에 맞춰 전체 가사 싱크가 함께 이동합니다."
                          : "타임스탬프가 없는 가사의 첫 문장 시작 시간을 지정합니다."}
                      </small>
                    </div>

                    {!parsedJson.data.hasTimestamps ? (
                      <div className="po-field-block">
                        <label htmlFor="json-step-sec">문장당 기본 간격 (초)</label>
                        <input
                          id="json-step-sec"
                          className="po-input"
                          type="number"
                          min="1"
                          max="20"
                          step="0.2"
                          value={jsonStepSeconds}
                          onChange={(event) => setJsonStepSeconds(event.target.value)}
                        />
                        <small className="po-field-hint">추가 후 학습 화면의 [싱크] 도구에서 탭하여 정확히 맞출 수 있습니다.</small>
                      </div>
                    ) : (
                      <div className="po-field-block">
                        <label htmlFor="json-title-edit">곡 제목 / 아티스트 확인</label>
                        <div className="po-grid-2-compact">
                          <input
                            id="json-title-edit"
                            className="po-input"
                            value={jsonTitleOverride}
                            onChange={(event) => setJsonTitleOverride(event.target.value)}
                            placeholder="곡 제목"
                          />
                          <input
                            aria-label="아티스트"
                            className="po-input"
                            value={jsonArtistOverride}
                            onChange={(event) => setJsonArtistOverride(event.target.value)}
                            placeholder="아티스트"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {matchingExistingSong ? (
                    <label className="po-checkbox-row">
                      <input
                        type="checkbox"
                        checked={replaceExisting}
                        onChange={(event) => setReplaceExisting(event.target.checked)}
                      />
                      <span>
                        <b>보관함의 기존 “{matchingExistingSong.title}” 곡에 덮어쓰기</b>
                        <small>체크 해제 시 별도의 새 곡으로 추가합니다.</small>
                      </span>
                    </label>
                  ) : null}
                </div>
              ) : null}

              <div className="po-inline-disclosure">
                <button
                  type="button"
                  className="po-disclosure-trigger"
                  aria-expanded={promptHelpOpen}
                  onClick={() => setPromptHelpOpen((value) => !value)}
                >
                  {promptHelpOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  <span>PC에서 외부 AI(ChatGPT·Claude 등)로 JSON을 직접 만들 때 쓰는 프롬프트</span>
                </button>
                {promptHelpOpen ? (
                  <div className="po-disclosure-panel po-stack-tight">
                    <div className="po-field-label-row">
                      <span className="po-muted-caption">불필요한 부연 설명 없이 깔끔한 학습용 JSON만 출력하도록 설계된 지침입니다.</span>
                      <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => void copyExternalPrompt()}>
                        {promptCopied ? <Check size={13} /> : <Copy size={13} />}
                        {promptCopied ? "복사됨" : "프롬프트 복사"}
                      </button>
                    </div>
                    <textarea
                      className="po-textarea po-mono"
                      rows={5}
                      readOnly
                      value={buildExternalSongCreationPrompt()}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {error ? (
            <div className="po-alert po-alert-error">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          ) : null}
        </div>

        <div className="po-modal-footer">
          <div />
          <div className="po-footer-right">
            <button type="button" className="po-btn po-btn-secondary" onClick={onClose}>
              취소
            </button>
            {tab === "youtube" ? (
              <button
                type="button"
                className="po-btn po-btn-primary"
                onClick={() => void submitYouTubeSong()}
                disabled={full || !video || !lrc.trim() || Boolean(busy)}
              >
                {busy === "submit-yt" ? <Loader2 className="po-spin" size={15} /> : <Plus size={15} />}
                곡 추가
              </button>
            ) : (
              <button
                type="button"
                className="po-btn po-btn-primary"
                onClick={submitJsonSong}
                disabled={!parsedJson.data || (full && !(matchingExistingSong && replaceExisting))}
              >
                <Sparkles size={15} />
                {matchingExistingSong && replaceExisting ? "기존 곡에 적용" : "학습 시작하기"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
