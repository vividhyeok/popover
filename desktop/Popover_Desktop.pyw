"""Popover Desktop — local Windows export companion."""
from __future__ import annotations
import ctypes
import json
import math
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = "https://popover-green.vercel.app"
MODELS = {"GPT-6 Astra (기본)": "gpt-6-astra", "GPT-5.6 Sol": "gpt-5.6-sol",
          "GPT-5.6 Terra": "gpt-5.6-terra", "GPT-5.6 Luna": "gpt-5.6-luna"}
TIME_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
SECTION = re.compile(r"^(intro|outro|instrumental|interlude|verse\s*\d*|chorus|pre[-\s]?chorus|bridge|hook|refrain|전주|간주|후주)(\s*[:\-].*)?$", re.I)
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

def api(path, payload, timeout=150):
    request = Request(BASE + path, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                      headers={"Content-Type": "application/json", "User-Agent": "PopoverDesktop/1.0"}, method="POST")
    try:
        with urlopen(request, timeout=timeout) as response:
            data = json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("error")
        except Exception:
            detail = None
        raise RuntimeError(detail or f"API 오류 (HTTP {exc.code})") from None
    except (URLError, TimeoutError):
        raise RuntimeError("Popover API에 연결하지 못했습니다. 인터넷 연결을 확인해주세요.") from None
    if not isinstance(data, dict):
        raise RuntimeError("API 응답 형식이 올바르지 않습니다.")
    return data

def parse_lrc(raw):
    lines = []
    for line in raw.splitlines():
        matches = list(TIME_RE.finditer(line))
        words = TIME_RE.sub("", line).strip()
        if not words:
            continue
        for match in matches:
            fraction = (match.group(3) or "0").ljust(3, "0")[:3]
            start = int(match.group(1))*60 + int(match.group(2)) + int(fraction)/1000
            lines.append({"start": start, "english": words})
    lines.sort(key=lambda x: x["start"])
    for i, line in enumerate(lines):
        line["end"] = lines[i+1]["start"] if i+1 < len(lines) else max(line["start"]+4, 240)
    if not lines:
        raise ValueError("시간 정보가 포함된 LRC 가사가 필요합니다.")
    return lines

def section(line):
    value = line.strip()
    return not value or bool(re.fullmatch(r"\[[^\]]+\]", value) or SECTION.fullmatch(value))

def score(video, result):
    def tokens(value):
        value = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", value.lower())
        value = re.sub(r"official|video|audio|lyrics?|mv|music", " ", value)
        return set(re.sub(r"[^a-z0-9가-힣]+", " ", value).split())
    one = tokens(f"{video.get('artist','')} {video.get('title','')}")
    other = tokens(f"{result.get('artist','')} {result.get('title','')}")
    return sum(3 if len(token)>2 else 1 for token in one & other)

def merge_lines(lines, suggestions):
    boundaries = {math.floor(x["after"]) for x in suggestions if isinstance(x, dict)
                  and isinstance(x.get("after"), (int,float)) and math.isfinite(x["after"]) and 1 <= x["after"] < len(lines)}
    out, index = [], 0
    while index < len(lines):
        cursor = index
        group = [lines[index]]
        while cursor+1 in boundaries and cursor+1 < len(lines):
            next_line = lines[cursor+1]
            if re.fullmatch(r"\[[^\]]+\]", group[-1]["english"].strip()) or re.fullmatch(r"\[[^\]]+\]", next_line["english"].strip()):
                break
            group.append(next_line)
            cursor += 1
        merged = dict(group[0])
        merged["english"] = " ".join(" ".join(x["english"].strip() for x in group).split())
        merged["end"] = group[-1]["end"]
        out.append(merged)
        index = cursor+1
    return out

def timestamp(seconds):
    cs = max(0, math.floor(seconds*100 + .5))
    return f"[{cs//6000:02d}:{cs//100%60:02d}.{cs%100:02d}]"

def clean_line(value):
    return re.sub(r"[\r\n]+", " ", str(value or "")).strip()

def make_lrc(title, artist, lines, shift_ms=0, inline=False):
    result = ["[ti:"+re.sub(r"[\[\]]","",clean_line(title))+"]", "[ar:"+re.sub(r"[\[\]]","",clean_line(artist))+"]"]
    for line in lines:
        if section(line["english"]):
            continue
        tag = timestamp(line["start"]+shift_ms/1000)
        en, ko = clean_line(line["english"]), clean_line(line.get("korean"))
        if inline:
            result.append(tag+en+(" / "+ko if ko else ""))
        else:
            result.append(tag+en)
            if ko:
                result.append(tag+ko)
    return "\r\n".join(result)+"\r\n"

def safe_stem(artist, title):
    value = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", " - ".join(filter(None,[clean_line(artist),clean_line(title)])))[:145].rstrip(" .")
    if re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)",value,re.I):
        value = "_"+value
    return value or "Popover"

def free_stem(folder, stem):
    candidate, i = stem, 2
    while (folder/(candidate+".mp3")).exists() or (folder/(candidate+".lrc")).exists():
        candidate = f"{stem} ({i})"; i += 1
    return candidate

def write_lrc_new(path, text):
    with path.open("x", encoding="utf-8", newline="") as f:
        f.write(text)

def find_tools():
    ytdlp = shutil.which("yt-dlp")
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        sibling = Path(ffprobe).with_name("ffmpeg.exe" if os.name=="nt" else "ffmpeg")
        if sibling.is_file():
            ffmpeg = str(sibling)
    if not all((ytdlp,ffmpeg,ffprobe)):
        raise RuntimeError("yt-dlp, FFmpeg, ffprobe가 PATH에 필요합니다.")
    return ytdlp, ffmpeg, ffprobe

def extract_audio(video_id, directory):
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("유효한 YouTube 영상 ID가 아닙니다.")
    yt, ffmpeg, _ = find_tools()
    command = [yt, "--ignore-config", "--no-playlist", "--no-warnings", "--extract-audio",
               "--audio-format", "mp3", "--audio-quality", "0", "--ffmpeg-location", str(Path(ffmpeg).parent),
               "--output", str(directory/"audio.%(ext)s"), "--", "https://www.youtube.com/watch?v="+video_id]
    try:
        proc = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              encoding="utf-8", errors="replace", timeout=600, creationflags=NO_WINDOW)
    except subprocess.TimeoutExpired:
        raise RuntimeError("음원 처리 시간이 초과되었습니다.") from None
    output = directory/"audio.mp3"
    if proc.returncode or not output.is_file() or output.stat().st_size==0:
        detail = next((x.strip() for x in reversed(proc.stdout.splitlines()) if "ERROR:" in x), "")
        raise RuntimeError("음원을 받지 못했습니다. "+detail[:300])
    return output

def prepare_song(options, say):
    secret, model = options["key"], options["model"]
    auth = {"apiKey": secret, "model": model} if secret else {"model": model}
    say("곡 정보 확인 중…")
    video = api("/api/youtube/resolve", {"input": options["url"]})
    video_id = str(video.get("videoId",""))
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}",video_id):
        raise RuntimeError("YouTube 영상 정보를 확인하지 못했습니다.")
    title, artist = video.get("title") or "YouTube video", video.get("artist") or ""
    try:
        metadata = api("/api/music/metadata", {"title":video.get("originalTitle") or title,
                        "channel":video.get("originalChannel") or artist, "apiKey":secret}, timeout=45)
        title, artist = metadata.get("title") or title, metadata.get("artist") or artist
    except Exception:
        pass
    if options["manual_lrc"]:
        raw = Path(options["manual_lrc"]).read_text(encoding="utf-8-sig")
    else:
        say("Genie 싱크 가사 검색 중…")
        results = api("/api/genie/search",{"query":f"{artist} {title}"}) .get("results", [])
        if not results:
            raise RuntimeError("Genie에서 가사를 찾지 못했습니다. LRC 파일을 직접 선택해주세요.")
        best = max(results,key=lambda item:score({"artist":artist,"title":title},item))
        if score({"artist":artist,"title":title},best)==0:
            raise RuntimeError("곡과 일치하는 Genie 가사를 찾지 못했습니다. LRC 파일을 직접 선택해주세요.")
        say("Genie 선택: "+str(best.get("artist",""))+" · "+str(best.get("title","")))
        raw = api("/api/genie/lyrics", {"songId":str(best["id"])}).get("lrc","")
        title, artist = best.get("title") or title, best.get("artist") or artist
    lines = parse_lrc(raw)
    say(f"가사 {len(lines)}개 구절 · AI 문장 정리 중…")
    if options["merge"] and len(lines)>1:
        request = {"title":title, "artist":artist, "lyrics":lines, **auth}
        data = api("/api/lyrics/merge", request)
        lines = merge_lines(lines,data.get("merges",[]))
    english = [line["english"] for line in lines]
    translations, notes = [None]*len(lines), [None]*len(lines)
    for start in range(0,len(lines),8):
        end = min(start+8,len(lines))
        say(f"AI 번역 중… {end}/{len(lines)}")
        data = api("/api/translate", {"title":title,"artist":artist,"lyrics":english,"startIndex":start,
                   "endIndex":end,"existingTranslations":translations,"existingNotes":notes,**auth})
        translated = data.get("translations")
        if not isinstance(translated,list) or len(translated)!=end-start:
            raise RuntimeError("번역 응답이 불완전합니다. 다시 시도해주세요.")
        if any(not isinstance(value,str) for value in translated):
            raise RuntimeError("번역 응답 형식이 올바르지 않습니다.")
        translations[start:end] = translated
        study_notes = data.get("studyNotes") or []
        for i in range(end-start):
            notes[start+i] = study_notes[i] if i < len(study_notes) else None
    for line, translation in zip(lines,translations):
        line["korean"] = translation
    return title, artist, video_id, lines

def run_job(options,say):
    folder = Path(options["folder"]).expanduser().resolve()
    folder.mkdir(parents=True,exist_ok=True)
    if options["audio"]:
        if not options["authorized"]:
            raise RuntimeError("다운로드 권한이 있는 영상만 음원으로 저장할 수 있습니다.")
        find_tools()
    title,artist,video_id,lines = prepare_song(options,say)
    stem = free_stem(folder,safe_stem(artist,title))
    lrc_path = folder/(stem+".lrc")
    mp3_path = None
    lyric_text=make_lrc(title,artist,lines,options["shift"],options["inline"])
    if options["audio"]:
        say("yt-dlp 음원 다운로드 및 MP3 변환 중…")
        with tempfile.TemporaryDirectory(prefix="popover-") as tmp:
            audio = extract_audio(video_id,Path(tmp))
            mp3_path = folder/(stem+".mp3")
            created_mp3 = False
            try:
                with mp3_path.open("xb") as target, audio.open("rb") as source:
                    created_mp3 = True
                    shutil.copyfileobj(source,target)
                write_lrc_new(lrc_path,lyric_text)
            except Exception:
                if created_mp3:
                    mp3_path.unlink(missing_ok=True)
                raise
    else:
        write_lrc_new(lrc_path,lyric_text)
    return {"title":title,"artist":artist,"lines":lines,"lrc":lrc_path,"mp3":mp3_path,"shift":options["shift"],"inline":options["inline"]}

class Player:
    def __init__(self):
        self.opened=False
        self.dll=ctypes.windll.winmm if os.name=="nt" else None
    def cmd(self, text):
        if not self.dll:
            raise RuntimeError("오디오 미리 듣기는 Windows에서 지원됩니다.")
        buf=ctypes.create_unicode_buffer(256)
        code=self.dll.mciSendStringW(text,buf,len(buf),None)
        if code:
            raise RuntimeError("MP3 미리 듣기를 사용할 수 없습니다.")
        return buf.value
    def open(self,path):
        self.close()
        self.cmd(f'open "{path}" type mpegvideo alias popover_audio')
        self.opened=True; self.cmd("set popover_audio time format milliseconds")
    def close(self):
        if self.opened:
            try: self.cmd("close popover_audio")
            except Exception: pass
        self.opened=False
    def position(self):
        return int(self.cmd("status popover_audio position"))
    def length(self):
        return int(self.cmd("status popover_audio length"))
    def toggle(self):
        if self.cmd("status popover_audio mode")=="playing": self.cmd("pause popover_audio")
        else: self.cmd("play popover_audio")
    def seek(self,ms):
        playing=self.cmd("status popover_audio mode")=="playing"
        self.cmd(f"seek popover_audio to {max(0,min(ms,self.length()))}")
        if playing: self.cmd("play popover_audio")

BG="#101114"; PANEL="#191b20"; FG="#f4f4f5"; MUTED="#afb0b9"; ACCENT="#c2f45d"
class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Popover Desktop · MP3 & LRC")
        self.configure(bg=BG); self.geometry("860x720"); self.minsize(720,650)
        self.protocol("WM_DELETE_WINDOW", self.closing)
        self.events=queue.Queue(); self.busy=False; self.result=None; self.player=Player()
        self.url=tk.StringVar(); self.folder=tk.StringVar(value=str(Path.home()/"Downloads"/"Popover"))
        self.key=tk.StringVar(value=os.environ.get("OPENAI_API_KEY","")); self.model=tk.StringVar(value=next(iter(MODELS)))
        self.shift=tk.StringVar(value="0"); self.inline=tk.BooleanVar(value=False); self.merge=tk.BooleanVar(value=True)
        self.authorized=tk.BooleanVar(value=False); self.manual=tk.StringVar(); self.status=tk.StringVar(value="YouTube 주소를 입력하세요.")
        self.clock=tk.StringVar(value="0:00"); self.selected_lines=[]
        self.build(); self.after(150,self.poll)
    def label(self,parent,text,**kwargs):
        return tk.Label(parent,text=text,bg=kwargs.pop("bg",BG),fg=kwargs.pop("fg",FG),font=kwargs.pop("font",("Malgun Gothic",10)),**kwargs)
    def button(self,parent,text,command,primary=False):
        return tk.Button(parent,text=text,command=command,background=ACCENT if primary else PANEL,
                         foreground=BG if primary else FG,activebackground="#a8d64e" if primary else "#30333a",
                         activeforeground=BG if primary else FG,relief="flat",bd=0,padx=12,pady=8,font=("Malgun Gothic",10,"bold"),cursor="hand2")
    def entry(self,parent,var,show=None):
        return tk.Entry(parent,textvariable=var,show=show or "",bg=PANEL,fg=FG,insertbackground=FG,relief="flat",font=("Malgun Gothic",11))
    def check(self,parent,text,var):
        return tk.Checkbutton(parent,text=text,variable=var,bg=BG,fg=MUTED,selectcolor=PANEL,
                              activebackground=BG,activeforeground=FG,font=("Malgun Gothic",9),bd=0)
    def build(self):
        self.columnconfigure(0,weight=1); self.rowconfigure(3,weight=1)
        header=tk.Frame(self,bg=BG); header.grid(row=0,column=0,sticky="ew",padx=26,pady=(21,12))
        self.label(header,"▥  popover",fg=ACCENT,font=("Segoe UI",21,"bold")).pack(side="left")
        self.label(header,"MP3  +  LRC",fg=MUTED,font=("Segoe UI",11,"bold")).pack(side="right")
        form=tk.Frame(self,bg=BG); form.grid(row=1,column=0,sticky="ew",padx=26); form.columnconfigure(1,weight=1)
        self.label(form,"YouTube 주소").grid(row=0,column=0,sticky="w",pady=6,padx=(0,18))
        self.entry(form,self.url).grid(row=0,column=1,columnspan=2,sticky="ew",ipady=7,pady=6)
        self.label(form,"저장 폴더").grid(row=1,column=0,sticky="w",pady=6)
        self.entry(form,self.folder).grid(row=1,column=1,sticky="ew",ipady=7,pady=6)
        self.button(form,"선택",lambda:self.folder.set(filedialog.askdirectory(initialdir=self.folder.get()) or self.folder.get())).grid(row=1,column=2,padx=(8,0))
        self.label(form,"OpenAI API 키").grid(row=2,column=0,sticky="w",pady=6)
        self.entry(form,self.key,"•").grid(row=2,column=1,columnspan=2,sticky="ew",ipady=7,pady=6)
        self.label(form,"AI 모델").grid(row=3,column=0,sticky="w")
        style=ttk.Style(self); style.theme_use("clam")
        style.configure("TCombobox",fieldbackground=PANEL,foreground=FG,background=PANEL)
        ttk.Combobox(form,textvariable=self.model,values=list(MODELS),state="readonly",font=("Malgun Gothic",10)).grid(row=3,column=1,columnspan=2,sticky="ew",pady=4)
        checks=tk.Frame(form,bg=BG); checks.grid(row=4,column=0,columnspan=3,sticky="ew",pady=(6,0))
        self.check(checks,"AI 문장 정리",self.merge).pack(side="left")
        self.check(checks,"한 줄 호환 LRC",self.inline).pack(side="left")
        self.button(checks,"직접 LRC 선택 (선택)",self.choose_manual).pack(side="right")
        self.manual_label=self.label(form,"Genie 자동 가사 검색",fg=MUTED,font=("Malgun Gothic",9))
        self.manual_label.grid(row=5,column=0,columnspan=3,sticky="w")
        self.check(form,"다운로드 권한이 있는 영상입니다 (MP3 저장 시 필요)",self.authorized).grid(row=6,column=0,columnspan=3,sticky="w",pady=(5,0))
        actions=tk.Frame(self,bg=BG); actions.grid(row=2,column=0,sticky="ew",padx=26,pady=(12,10))
        self.audio_btn=self.button(actions,"MP3 + LRC 다운로드",lambda:self.start(True),True);self.audio_btn.pack(side="left")
        self.lrc_btn=self.button(actions,"LRC만 다운로드",lambda:self.start(False));self.lrc_btn.pack(side="left",padx=8)
        self.label(actions,"키는 파일에 저장하지 않습니다.",fg=MUTED,font=("Malgun Gothic",9)).pack(side="right")
        center=tk.Frame(self,bg=PANEL,padx=16,pady=12);center.grid(row=3,column=0,sticky="nsew",padx=26);center.columnconfigure(0,weight=1);center.rowconfigure(2,weight=1)
        self.label(center,"가사 미리보기 · 싱크 조정",bg=PANEL,font=("Malgun Gothic",12,"bold")).grid(row=0,column=0,sticky="w")
        self.label(center,"구절 선택 → 재생 위치 이동 → 현재 위치에 맞춤",bg=PANEL,fg=MUTED,font=("Malgun Gothic",9)).grid(row=1,column=0,sticky="w",pady=(3,8))
        self.listbox=tk.Listbox(center,bg="#111216",fg=FG,selectbackground="#3d5226",font=("Malgun Gothic",10),relief="flat",height=6,exportselection=False)
        self.listbox.grid(row=2,column=0,sticky="nsew")
        scroll=ttk.Scrollbar(center,orient="vertical",command=self.listbox.yview);scroll.grid(row=2,column=1,sticky="ns");self.listbox.configure(yscrollcommand=scroll.set)
        controls=tk.Frame(center,bg=PANEL);controls.grid(row=3,column=0,columnspan=2,sticky="ew",pady=(8,0))
        self.play_btn=self.button(controls,"재생 / 정지",self.toggle);self.play_btn.pack(side="left")
        self.label(controls,"",bg=PANEL,textvariable=self.clock,fg=MUTED).pack(side="left",padx=7)
        self.button(controls,"구절로 이동",self.seek_line).pack(side="left")
        self.button(controls,"현재 위치에 맞춤",self.align).pack(side="left",padx=5)
        self.label(controls,"보정 ms",bg=PANEL,fg=MUTED).pack(side="left",padx=(5,3))
        self.entry(controls,self.shift).pack(side="left",ipady=5); self.shift_entry=controls.winfo_children()[-1]; self.shift_entry.configure(width=7)
        self.button(controls,"LRC 다시 저장",self.resave).pack(side="right")
        footer=tk.Frame(self,bg=BG);footer.grid(row=4,column=0,sticky="ew",padx=26,pady=(10,18));footer.columnconfigure(0,weight=1)
        self.label(footer,"",textvariable=self.status,fg=MUTED,wraplength=660,justify="left").grid(row=0,column=0,sticky="w")
        self.progress=ttk.Progressbar(footer,mode="indeterminate");self.progress.grid(row=1,column=0,sticky="ew",pady=(7,0))
        self.button(footer,"폴더 열기",self.open_folder).grid(row=0,column=1,rowspan=2,padx=(9,0))
    def choose_manual(self):
        name=filedialog.askopenfilename(filetypes=[("LRC 가사","*.lrc"),("모든 파일","*.*")])
        if name: self.manual.set(name);self.manual_label.configure(text=Path(name).name)
    def start(self,audio):
        if self.busy:return
        if not self.url.get().strip():messagebox.showinfo("Popover","YouTube 주소를 입력해주세요.");return
        if audio and not self.authorized.get():messagebox.showinfo("Popover","다운로드 권한이 있는 영상임을 확인해주세요.");return
        try: shift=int(self.shift.get())
        except ValueError:messagebox.showerror("Popover","보정값은 정수 밀리초입니다.");return
        if not self.folder.get().strip():messagebox.showerror("Popover","저장 폴더를 선택해주세요.");return
        options={"url":self.url.get().strip(),"folder":self.folder.get(),"key":self.key.get().strip(),
                 "model":MODELS[self.model.get()],"merge":self.merge.get(),"inline":self.inline.get(),
                 "manual_lrc":self.manual.get(),"shift":shift,"audio":audio,"authorized":self.authorized.get()}
        self.busy=True;self.audio_btn.configure(state="disabled");self.lrc_btn.configure(state="disabled")
        self.progress.start(12);self.status.set("준비 중…")
        def worker():
            try:self.events.put(("done",run_job(options,lambda msg:self.events.put(("status",msg)))))
            except Exception as exc:self.events.put(("error",str(exc)))
        threading.Thread(target=worker,daemon=True).start()
    def poll(self):
        try:
            while True:
                kind,value=self.events.get_nowait()
                if kind=="status":self.status.set(value)
                elif kind=="error":
                    self.finish();self.status.set("실패: "+value);messagebox.showerror("다운로드 실패",value)
                elif kind=="done":
                    self.finish();self.result=value;self.shift.set(str(value["shift"]));self.refresh_lines()
                    if value["mp3"]:
                        try:self.player.open(value["mp3"])
                        except Exception:self.player.close()
                    else:self.player.close()
                    self.status.set("저장 완료: "+value["lrc"].name+(" + MP3" if value["mp3"] else ""))
        except queue.Empty:pass
        if self.player.opened:
            try:
                p=self.player.position()//1000; self.clock.set(f"{p//60}:{p%60:02d}")
            except Exception:pass
        self.after(150,self.poll)
    def finish(self):
        self.busy=False;self.progress.stop();self.audio_btn.configure(state="normal");self.lrc_btn.configure(state="normal")
    def refresh_lines(self):
        self.listbox.delete(0,"end");self.selected_lines=[]
        if not self.result:return
        offset=int(self.shift.get())/1000
        for x in self.result["lines"]:
            if section(x["english"]):continue
            self.selected_lines.append(x)
            self.listbox.insert("end",timestamp(x["start"]+offset)+"  "+x["english"]+"  /  "+str(x.get("korean","")))
    def current_line(self):
        selected=self.listbox.curselection()
        if not selected:raise RuntimeError("가사 구절을 먼저 선택해주세요.")
        return self.selected_lines[selected[0]]
    def toggle(self):
        if not self.player.opened:messagebox.showinfo("미리 듣기","다운로드한 MP3가 있어야 합니다.");return
        try:self.player.toggle()
        except Exception as exc:self.status.set(str(exc))
    def seek_line(self):
        try:self.player.seek(round(self.current_line()["start"]*1000)+int(self.shift.get()))
        except Exception as exc:self.status.set(str(exc))
    def align(self):
        try:
            line=self.current_line()
            self.shift.set(str(self.player.position()-round(line["start"]*1000)))
            self.resave()
        except Exception as exc:self.status.set(str(exc))
    def resave(self):
        if not self.result:return
        try:
            shift=int(self.shift.get())
            text=make_lrc(self.result["title"],self.result["artist"],self.result["lines"],shift,self.inline.get())
            path=self.result["lrc"];temp=path.with_name(path.name+".tmp")
            try:
                with temp.open("x",encoding="utf-8",newline="") as f:f.write(text)
                temp.replace(path)
            except Exception:
                raise RuntimeError("LRC를 다시 저장하지 못했습니다.") from None
            self.refresh_lines();self.status.set(f"LRC 싱크 보정 저장 완료 ({shift:+d} ms)")
        except Exception as exc:messagebox.showerror("싱크 보정",str(exc))
    def open_folder(self):
        try:os.startfile(str(self.result["lrc"].parent if self.result else Path(self.folder.get())))
        except Exception:messagebox.showinfo("Popover","저장 폴더가 아직 없습니다.")
    def closing(self):
        if self.busy and not messagebox.askyesno("Popover","작업 중입니다. 종료할까요?"):return
        self.player.close();self.destroy()

if __name__=="__main__":
    App().mainloop()
