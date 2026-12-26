"use client";

import { AlertCircle, Check, Copy, Loader2, Wrench, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { requestJsonSyntaxRepair } from "@/lib/ai-client";
import { buildTranslationPrompt } from "@/lib/song-share";
import type { Song } from "@/lib/types";

export type ImportedTranslation = { korean: string; note?: string };

const normalizedLineKey = (value: string) =>
  value.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();

function parseImportedTranslation(raw: string, song: Song): ImportedTranslation[] {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("JSON 객체를 찾지 못했습니다.");
  const parsed = JSON.parse(raw.slice(start, end + 1)) as {
    lines?: Array<{ index?: number; english?: string; korean?: string; note?: string | null }>;
  };
  if (!Array.isArray(parsed.lines) || parsed.lines.length !== song.lyrics.length) {
    throw new Error(`문장 수가 현재 곡(${song.lyrics.length}줄)과 맞지 않습니다.`);
  }
  return song.lyrics.map((line, index) => {
    const item = parsed.lines?.find((entry, position) => (entry.index ?? position + 1) === index + 1);
    if (!item?.korean) throw new Error(`${index + 1}번 문장의 번역이 비어 있습니다.`);
    if (item.english && normalizedLineKey(item.english) !== normalizedLineKey(line.english)) {
      throw new Error(`${index + 1}번 영어 원문이 현재 곡과 다릅니다.`);
    }
    return { korean: item.korean.trim(), note: item.note?.trim() || undefined };
  });
}

type Props = {
  song: Song;
  onClose: () => void;
  onApply: (translated: ImportedTranslation[]) => void;
};

export function TranslationImportDialog({ song, onClose, onApply }: Props) {
  const prompt = useMemo(() => buildTranslationPrompt(song), [song]);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [repairing, setRepairing] = useState(false);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const copyPrompt = async () => {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const apply = () => {
    setError("");
    try {
      onApply(parseImportedTranslation(result, song));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "번역 JSON을 적용하지 못했습니다.");
    }
  };

  const repairJson = async () => {
    if (!result.trim() || repairing) return;
    setRepairing(true);
    setError("");
    try {
      const repaired = await requestJsonSyntaxRepair(result, song.lyrics.length);
      setResult(repaired);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "JSON 문법 복구에 실패했습니다.");
    } finally {
      setRepairing(false);
    }
  };

  return (
    <div
      className="po-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <div className="po-modal po-modal-lg" role="dialog" aria-modal="true" aria-labelledby="trans-import-title">
        <div className="po-modal-header">
          <div>
            <h2 id="trans-import-title">외부 AI 번역 · 해설 붙여넣기</h2>
            <p>API 키 없이 ChatGPT·Claude 등에 프롬프트를 복사해 번역한 뒤 JSON 결과만 붙여넣습니다.</p>
          </div>
          <button type="button" className="po-icon-btn" aria-label="닫기" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="po-modal-body">
          <div className="po-grid-2">
            <div className="po-field-block">
              <div className="po-field-label-row">
                <label htmlFor="trans-prompt-box">1. AI 번역 프롬프트</label>
                <button type="button" className="po-btn po-btn-xs po-btn-secondary" onClick={() => void copyPrompt()}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? "복사됨" : "프롬프트 복사"}
                </button>
              </div>
              <textarea
                id="trans-prompt-box"
                className="po-textarea po-mono"
                rows={12}
                readOnly
                value={prompt}
              />
            </div>

            <div className="po-field-block">
              <div className="po-field-label-row">
                <label htmlFor="trans-json-box">2. AI가 출력한 JSON 붙여넣기</label>
                {error ? (
                  <button
                    type="button"
                    className="po-btn po-btn-xs po-btn-ghost"
                    onClick={() => void repairJson()}
                    disabled={repairing}
                  >
                    {repairing ? <Loader2 className="po-spin" size={13} /> : <Wrench size={13} />}
                    JSON 문법 복구
                  </button>
                ) : null}
              </div>
              <textarea
                id="trans-json-box"
                className="po-textarea po-mono"
                rows={12}
                value={result}
                onChange={(event) => setResult(event.target.value)}
                placeholder={'{\n  "version": 1,\n  "lines": [\n    { "index": 1, "english": "...", "korean": "...", "note": null }\n  ]\n}'}
              />
            </div>
          </div>

          {error ? (
            <div className="po-alert po-alert-error" style={{ marginTop: 12 }}>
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
            <button type="button" className="po-btn po-btn-primary" onClick={apply} disabled={!result.trim()}>
              <Check size={15} /> 번역 적용
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
