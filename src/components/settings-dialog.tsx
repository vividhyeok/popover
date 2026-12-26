"use client";

import { Check, ChevronRight, Download, KeyRound, Trash2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { OPENAI_MODEL_OPTIONS, type OpenAIModel } from "@/lib/ai-config";
import {
  loadOpenAIApiKey,
  loadOpenAIModel,
  saveOpenAIApiKey,
  saveOpenAIModel,
} from "@/lib/openai-key";
import type { PersistedState } from "@/lib/types";

type Props = {
  app: PersistedState;
  onChange: (next: PersistedState) => void;
  onClose: () => void;
  onNotify: (message: string, tone?: "normal" | "error" | "success") => void;
};

export function SettingsDialog({ app, onChange, onClose, onNotify }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [savedKey, setSavedKey] = useState(() => loadOpenAIApiKey());
  const [apiKeyDraft, setApiKeyDraft] = useState(() => loadOpenAIApiKey());
  const [model, setModel] = useState<OpenAIModel>(() => loadOpenAIModel());
  const [aiOpen, setAiOpen] = useState(true);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const updateSettings = (partial: Partial<PersistedState["settings"]>) => {
    onChange({
      ...app,
      settings: {
        ...app.settings,
        ...partial,
      },
    });
  };

  const handleSaveKey = () => {
    const trimmed = apiKeyDraft.trim();
    saveOpenAIApiKey(trimmed);
    setSavedKey(trimmed);
    onNotify(trimmed ? "OpenAI API 키를 저장했습니다." : "OpenAI API 키를 비웠습니다.", "success");
  };

  const handleClearKey = () => {
    saveOpenAIApiKey("");
    setSavedKey("");
    setApiKeyDraft("");
    onNotify("저장된 OpenAI API 키를 삭제했습니다.");
  };

  const handleModelChange = (nextModel: OpenAIModel) => {
    setModel(nextModel);
    saveOpenAIModel(nextModel);
  };

  const exportBackup = () => {
    const blob = new Blob([JSON.stringify(app, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `popover-backup-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const importBackup = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as PersistedState;
      if (parsed.version !== 1 || !Array.isArray(parsed.songs)) {
        throw new Error("유효한 Popover 백업 파일이 아닙니다.");
      }
      onChange({
        ...app,
        ...parsed,
        settings: { ...app.settings, ...parsed.settings },
      });
      onNotify("전체 보관함 백업을 복원했습니다.", "success");
    } catch (caught) {
      onNotify(caught instanceof Error ? caught.message : "백업 파일을 읽지 못했습니다.", "error");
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
      <div className="po-modal po-modal-md" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="po-modal-header">
          <div>
            <h2 id="settings-title">설정</h2>
            <p>화면 스타일, 학습 동작, OpenAI 자동화 및 전체 백업을 관리합니다.</p>
          </div>
          <button type="button" className="po-icon-btn" aria-label="닫기" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="po-modal-body po-settings-list">
          <div className="po-setting-row">
            <div>
              <b>화면 테마</b>
              <small>장시간 학습에 편안한 웜 페이퍼 또는 차분한 무채색 다크 테마</small>
            </div>
            <div className="po-segmented-sm">
              <button
                type="button"
                className={app.settings.theme === "light" ? "active" : ""}
                onClick={() => updateSettings({ theme: "light" })}
              >
                라이트
              </button>
              <button
                type="button"
                className={app.settings.theme === "dark" ? "active" : ""}
                onClick={() => updateSettings({ theme: "dark" })}
              >
                다크
              </button>
            </div>
          </div>

          <div className="po-setting-row">
            <div>
              <b>글자 크기</b>
              <small>영어 가사와 한글 해석의 기본 타이포그래피 배율</small>
            </div>
            <div className="po-segmented-sm">
              <button
                type="button"
                className={app.settings.fontScale === "normal" ? "active" : ""}
                onClick={() => updateSettings({ fontScale: "normal" })}
              >
                기본
              </button>
              <button
                type="button"
                className={app.settings.fontScale === "large" ? "active" : ""}
                onClick={() => updateSettings({ fontScale: "large" })}
              >
                크게
              </button>
            </div>
          </div>

          <label className="po-setting-row po-setting-clickable">
            <div>
              <b>받아쓰기 문장 자동 반복</b>
              <small>현재 문장을 완성할 때까지 해당 구간을 자연스럽게 반복 재생합니다.</small>
            </div>
            <input
              type="checkbox"
              className="po-switch-check"
              checked={app.settings.dictationAutoRepeat}
              onChange={(event) => updateSettings({ dictationAutoRepeat: event.target.checked })}
            />
          </label>

          <label className="po-setting-row po-setting-clickable">
            <div>
              <b>문장 완성 후 다음 문장으로 이동</b>
              <small>마지막 빈칸에서 Enter를 눌러 정답이면 자동으로 다음 문장으로 넘어갑니다.</small>
            </div>
            <input
              type="checkbox"
              className="po-switch-check"
              checked={app.settings.autoAdvance}
              onChange={(event) => updateSettings({ autoAdvance: event.target.checked })}
            />
          </label>

          <label className="po-setting-row po-setting-clickable">
            <div>
              <b>받아쓰기에서 한글 뜻 기본 펼침</b>
              <small>꺼두면 필요할 때만 뜻 힌트 섹션을 펼쳐 확인할 수 있습니다.</small>
            </div>
            <input
              type="checkbox"
              className="po-switch-check"
              checked={app.settings.showKoreanInDictation}
              onChange={(event) => updateSettings({ showKoreanInDictation: event.target.checked })}
            />
          </label>

          <div className="po-setting-row">
            <div>
              <b>보관함 최대 곡 수</b>
              <small>브라우저 로컬 저장소에 보관할 최대 곡 수</small>
            </div>
            <div className="po-segmented-sm">
              {[8, 12, 20, 30].map((count) => (
                <button
                  key={count}
                  type="button"
                  className={app.settings.maxSongs === count ? "active" : ""}
                  onClick={() => updateSettings({ maxSongs: count })}
                >
                  {count}곡
                </button>
              ))}
            </div>
          </div>

          <div className="po-inline-disclosure">
            <button
              type="button"
              className="po-disclosure-trigger"
              aria-expanded={aiOpen}
              onClick={() => setAiOpen((value) => !value)}
            >
              <ChevronRight size={15} className="po-chevron" />
              <span>OpenAI 자동화 설정 (문장 병합 · 번역 · 핵심 해설)</span>
            </button>
            {aiOpen ? (
              <div className="po-disclosure-panel po-stack">
                <div className="po-field-block">
                  <label htmlFor="openai-model-select">모델 선택</label>
                  <select
                    id="openai-model-select"
                    className="po-select po-select-full"
                    value={model}
                    onChange={(event) => handleModelChange(event.target.value as OpenAIModel)}
                  >
                    {OPENAI_MODEL_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label} — {option.description}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="po-field-block">
                  <label htmlFor="openai-key-input">OpenAI API 키 (현재 브라우저에만 저장되며 공유 JSON에는 제외됨)</label>
                  <div className="po-input-group">
                    <span className="po-input-icon">
                      <KeyRound size={14} />
                    </span>
                    <input
                      id="openai-key-input"
                      type="password"
                      autoComplete="off"
                      className="po-input po-mono"
                      value={apiKeyDraft}
                      onChange={(event) => setApiKeyDraft(event.target.value)}
                      placeholder="sk-..."
                    />
                    <button
                      type="button"
                      className="po-btn po-btn-secondary"
                      onClick={handleSaveKey}
                      disabled={!apiKeyDraft.trim() && !savedKey}
                    >
                      {savedKey && apiKeyDraft.trim() === savedKey ? <Check size={14} /> : null}
                      {savedKey && apiKeyDraft.trim() === savedKey ? "저장됨" : "저장"}
                    </button>
                    {savedKey ? (
                      <button
                        type="button"
                        className="po-icon-btn"
                        aria-label="API 키 삭제"
                        onClick={handleClearKey}
                      >
                        <Trash2 size={15} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <div className="po-setting-row">
            <div>
              <b>전체 보관함 백업 · 복원</b>
              <small>모든 곡과 받아쓰기 진도를 파일로 보관합니다. (단일 곡 공유는 곡 상단의 [공유] 버튼 사용)</small>
            </div>
            <div className="po-inline-btns">
              <button type="button" className="po-btn po-btn-secondary" onClick={exportBackup}>
                <Download size={14} /> 백업
              </button>
              <button type="button" className="po-btn po-btn-secondary" onClick={() => fileRef.current?.click()}>
                <Upload size={14} /> 복원
              </button>
              <input
                ref={fileRef}
                hidden
                type="file"
                accept="application/json,.json"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void importBackup(file);
                  event.currentTarget.value = "";
                }}
              />
            </div>
          </div>
        </div>

        <div className="po-modal-footer">
          <div />
          <button type="button" className="po-btn po-btn-primary" onClick={onClose}>
            완료
          </button>
        </div>
      </div>
    </div>
  );
}
