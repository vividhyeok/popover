"use client";

import { Check, Copy, Download, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { offlineFilename } from "@/lib/offline-export";
import { serializeSongForShare } from "@/lib/song-share";
import type { Song } from "@/lib/types";

type Props = {
  song: Song;
  onClose: () => void;
  onCopied?: () => void;
};

export function ShareSongDialog({ song, onClose, onCopied }: Props) {
  const [includeProgress, setIncludeProgress] = useState(false);
  const [copied, setCopied] = useState(false);

  const jsonText = useMemo(
    () => serializeSongForShare(song, includeProgress),
    [song, includeProgress],
  );

  const translatedCount = useMemo(
    () => song.lyrics.filter((line) => Boolean(line.korean?.trim())).length,
    [song.lyrics],
  );
  const noteCount = useMemo(
    () => song.lyrics.filter((line) => Boolean(line.note?.trim())).length,
    [song.lyrics],
  );

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      const textarea = document.querySelector<HTMLTextAreaElement>("#share-song-json-area");
      textarea?.focus();
      textarea?.select();
      document.execCommand("copy");
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${offlineFilename(song.title, song.artist)}.popover.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="po-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <div className="po-modal po-modal-md" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
        <div className="po-modal-header">
          <div>
            <h2 id="share-dialog-title">현재 학습 데이터 공유 (JSON)</h2>
            <p>PC에서 정리한 문장 단위·번역·해설·싱크를 그대로 복사해 스마트폰에 붙여넣을 수 있습니다.</p>
          </div>
          <button type="button" className="po-icon-btn" aria-label="닫기" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="po-modal-body">
          <div className="po-share-summary">
            <div className="po-share-meta">
              <strong>{song.title}</strong>
              <span>{song.artist}</span>
            </div>
            <div className="po-badge-row">
              <span className="po-badge">{song.lyrics.length}문장</span>
              <span className="po-badge">번역 {translatedCount}개</span>
              <span className="po-badge">해설 {noteCount}개</span>
              {song.videoId ? <span className="po-badge">YouTube 연동됨</span> : null}
            </div>
          </div>

          <label className="po-checkbox-row">
            <input
              type="checkbox"
              checked={includeProgress}
              onChange={(event) => setIncludeProgress(event.target.checked)}
            />
            <span>
              <b>저장한 문장(★) 및 받아쓰기 학습 기록도 함께 포함</b>
              <small>체크하지 않으면 깔끔한 원본 학습 자료(영상·가사·번역·해설·싱크)만 공유됩니다.</small>
            </span>
          </label>

          <div className="po-field-block">
            <div className="po-field-label-row">
              <label htmlFor="share-song-json-area">공유용 JSON 데이터</label>
              <span className="po-muted-caption">카카오톡 나에게 보내기·메모장 등에 붙여넣으세요</span>
            </div>
            <textarea
              id="share-song-json-area"
              className="po-textarea po-mono"
              rows={9}
              readOnly
              value={jsonText}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
        </div>

        <div className="po-modal-footer">
          <button type="button" className="po-btn po-btn-ghost" onClick={handleDownload}>
            <Download size={15} /> 파일 저장
          </button>
          <div className="po-footer-right">
            <button type="button" className="po-btn po-btn-secondary" onClick={onClose}>
              닫기
            </button>
            <button type="button" className="po-btn po-btn-primary" onClick={() => void handleCopy()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? "복사 완료" : "JSON 복사하기"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
