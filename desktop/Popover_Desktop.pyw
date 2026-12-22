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
MODEL = "gpt-5.6-terra"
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
    command = [yt, "--ignore-config", "--no-playlist", "--extract-audio",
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

def validate_mp3(path, say=lambda _:None):
    path=Path(path)
    if not path.is_file() or path.stat().st_size==0:
        raise RuntimeError("MP3 파일이 없거나 비어 있습니다.")
    probe=shutil.which("ffprobe")
    if not probe:
        raise RuntimeError("ffprobe가 설치돼 있어야 음원 정상 여부를 확인할 수 있습니다.")
    ffmpeg=Path(probe).with_name("ffmpeg.exe" if os.name=="nt" else "ffmpeg")
    ffmpeg=str(ffmpeg) if ffmpeg.is_file() else shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg를 찾지 못했습니다.")
    say("MP3 재생 가능 여부 검사 중…")
    opts={"stdout":subprocess.PIPE,"stderr":subprocess.PIPE,"encoding":"utf-8","errors":"replace","creationflags":NO_WINDOW}
    result=subprocess.run([probe,"-v","error","-show_entries","format=duration:stream=codec_name,codec_type","-of","json",str(path)],timeout=45,**opts)
    try:
        info=json.loads(result.stdout);duration=float(info["format"]["duration"])
        audio=any(s.get("codec_type")=="audio" and s.get("codec_name")=="mp3" for s in info["streams"])
    except Exception:
        duration=0; audio=False
    if result.returncode or not audio or not math.isfinite(duration) or duration<=0:
        raise RuntimeError("정상적인 MP3 음원이 아닙니다. 다른 파일을 선택하거나 다시 다운로드해주세요.")
    decoded=subprocess.run([ffmpeg,"-v","error","-xerror","-i",str(path),"-map","0:a:0","-f","null","-"],timeout=180,**opts)
    if decoded.returncode:
        raise RuntimeError("MP3 디코딩 검사에 실패했습니다. 음원을 다시 준비해주세요.")
    return duration

def match_lyrics(options,say):
    say("YouTube 영상 정보 확인 중…")
    video=api("/api/youtube/resolve",{"input":options["url"]})
    video_id=str(video.get("videoId",""))
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}",video_id):
        raise RuntimeError("유효한 YouTube 영상 정보를 확인하지 못했습니다.")
    title,artist=video.get("title") or "YouTube video",video.get("artist") or ""
    if options.get("manual_lrc"):
        raw=Path(options["manual_lrc"]).read_text(encoding="utf-8-sig")
    else:
        say("Genie 싱크 가사 검색 중… (AI 사용 안 함)")
        query=options.get("query","").strip()
        if not query:
            query=re.sub(r"\([^)]*(?:official|video|audio|lyrics?|mv)[^)]*\)|\[[^\]]*(?:official|video|audio|lyrics?|mv)[^\]]*\]"," ",f"{artist} {title}",flags=re.I)
        results=api("/api/genie/search",{"query":" ".join(query.split())}).get("results",[])
        if not results:
            raise RuntimeError("Genie에서 가사를 찾지 못했습니다. 검색어를 직접 입력하거나 LRC 파일을 선택해주세요.")
        best=max(results,key=lambda item:score({"artist":artist,"title":title},item))
        if score({"artist":artist,"title":title},best)==0 and not options.get("query","").strip():
            raise RuntimeError("곡과 일치하는 Genie 가사를 찾지 못했습니다. 검색어를 직접 입력해주세요.")
        say("매칭: "+str(best.get("artist",""))+" · "+str(best.get("title","")))
        raw=api("/api/genie/lyrics",{"songId":str(best["id"])}).get("lrc","")
        title,artist=best.get("title") or title,best.get("artist") or artist
    lines=[line for line in parse_lrc(raw) if not section(line["english"])]
    if not lines:
        raise RuntimeError("번역할 싱크 가사가 없습니다.")
    return {"title":title,"artist":artist,"video_id":video_id,"lines":lines,"translations":[None]*len(lines)}

def prepare_audio(song,options,directory,say):
    if options.get("local_mp3"):
        say("선택한 MP3 확인 중…")
        audio=Path(options["local_mp3"]).resolve()
    else:
        if not options.get("authorized"):
            raise RuntimeError("다운로드 권한이 있는 영상인지 확인해주세요.")
        say("yt-dlp 음원 다운로드 중… (AI 사용 안 함)")
        audio=extract_audio(song["video_id"],directory)
    duration=validate_mp3(audio,say)
    return {"audio":audio,"duration":duration}

def translate_song(song,key,say):
    english=[line["english"] for line in song["lines"]]
    translations=song["translations"]
    for start in range(0,len(english),8):
        end=min(start+8,len(english))
        if all(isinstance(value,str) and value.strip() for value in translations[start:end]):
            continue
        say(f"Terra 번역 중… {end}/{len(english)}")
        payload={"title":song["title"],"artist":song["artist"],"lyrics":english,
                 "startIndex":start,"endIndex":end,"existingTranslations":translations,
                 "model":MODEL,"translationOnly":True}
        if key:payload["apiKey"]=key
        data=api("/api/translate",payload)
        translated=data.get("translations")
        if not isinstance(translated,list) or len(translated)!=end-start or any(not isinstance(v,str) or not v.strip() for v in translated):
            raise RuntimeError("번역 결과가 불완전합니다. 재시도하면 완료된 구간은 다시 요청하지 않습니다.")
        translations[start:end]=translated
    return [{**line,"korean":translation} for line,translation in zip(song["lines"],translations)]

def save_song(song,folder,key,inline,include_audio,say):
    folder=Path(folder).expanduser().resolve()
    folder.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder,prefix=".popover-test-"):pass
    if not song.get("audio") or not Path(song["audio"]).is_file() or not song.get("duration"):
        raise RuntimeError("음원이 정상적으로 준비되어야 번역할 수 있습니다.")
    # Translation never starts until the matched, verified MP3 exists and sync is approved.
    lines=translate_song(song,key,say)
    stem=free_stem(folder,safe_stem(song["artist"],song["title"]))
    lrc_path=folder/(stem+".lrc")
    lyric_text=make_lrc(song["title"],song["artist"],lines,0,inline)
    mp3_path=folder/(stem+".mp3") if include_audio else None
    created_mp3=False
    try:
        if mp3_path:
            with mp3_path.open("xb") as output, Path(song["audio"]).open("rb") as source:
                created_mp3=True;shutil.copyfileobj(source,output)
        write_lrc_new(lrc_path,lyric_text)
    except Exception:
        if created_mp3:mp3_path.unlink(missing_ok=True)
        raise
    return {"lrc":lrc_path,"mp3":mp3_path}

def shift_from(lines,index,target):
    updated=[dict(line) for line in lines]
    if index<0 or index>=len(updated):raise ValueError("구절을 선택해주세요.")
    if index>0 and target<updated[index-1]["start"]:
        raise ValueError("앞 구절보다 이전 시간으로 이동할 수 없습니다.")
    target=max(0,target)
    delta=target-updated[index]["start"]
    for line in updated[index:]:
        line["start"]=round(max(0,line["start"]+delta),3)
        line["end"]=round(max(line["start"],line["end"]+delta),3)
    if index>0:updated[index-1]["end"]=max(updated[index-1]["start"],updated[index]["start"])
    return updated

class Player:
    """SDL mixer preview; seeking and position are tracked in audio milliseconds."""
    def __init__(self):
        self.opened=False;self.playing=False;self.base=0;self.duration=0;self.path=None;self.mixer=None
    def open(self,path,duration):
        self.close()
        os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT","1")
        import pygame.mixer as mixer
        if not mixer.get_init():mixer.init()
        mixer.music.load(str(path))
        self.mixer=mixer;self.path=path;self.duration=round(duration*1000);self.opened=True
    def close(self):
        if self.mixer:
            try:self.mixer.music.stop();self.mixer.music.unload()
            except Exception:pass
        self.opened=False;self.playing=False;self.base=0
    def length(self):
        return self.duration
    def position(self):
        if not self.opened:raise RuntimeError("미리 듣기가 준비되지 않았습니다.")
        if self.playing:
            elapsed=self.mixer.music.get_pos()
            if elapsed<0:
                self.playing=False;self.base=self.duration
            return min(self.duration,self.base+max(0,elapsed))
        return self.base
    def pause(self):
        if self.playing:
            self.base=self.position();self.mixer.music.stop();self.playing=False
    def toggle(self):
        if not self.opened:raise RuntimeError("미리 듣기가 준비되지 않았습니다.")
        if self.playing:self.pause()
        else:
            if self.base>=self.duration:self.base=0
            self.mixer.music.play(start=self.base/1000);self.playing=True
    def seek(self,ms):
        if not self.opened:raise RuntimeError("미리 듣기가 준비되지 않았습니다.")
        playing=self.playing
        if playing:self.mixer.music.stop()
        self.base=max(0,min(ms,self.duration));self.playing=False
        if playing and self.base<self.duration:self.toggle()

BG="#101114";PANEL="#1b1d22";FG="#f4f4f5";MUTED="#a9adb7";ACCENT="#c2f45d";LINE="#30333c"
class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Popover Desktop · 2.0")
        self.configure(bg=BG);self.geometry("960x740");self.minsize(820,670)
        self.protocol("WM_DELETE_WINDOW",self.closing)
        self.events=queue.Queue();self.busy=False;self.song=None;self.result=None
        self.player=Player();self.temp=None;self.stage=0;self.dragging=False;self.seek_guard=False
        self.url=tk.StringVar();self.query=tk.StringVar();self.manual=tk.StringVar();self.local_audio=tk.StringVar()
        self.authorized=tk.BooleanVar(value=False);self.key=tk.StringVar(value=os.environ.get("OPENAI_API_KEY",""))
        self.folder=tk.StringVar(value=str(Path.home()/"Downloads"/"Popover"))
        self.output_mode=tk.StringVar(value="both");self.inline=tk.BooleanVar(value=False)
        self.status=tk.StringVar(value="YouTube 주소를 입력하세요.")
        self.clock=tk.StringVar(value="0:00 / 0:00");self.seek_var=tk.DoubleVar(value=0)
        self.match_label=tk.StringVar(value="");self.advanced=False;self.matched_options=None
        self.build();self.show(0);self.after(150,self.poll)
    def label(self,parent,text="",**kwargs):
        return tk.Label(parent,text=text,bg=kwargs.pop("bg",BG),fg=kwargs.pop("fg",FG),
                        font=kwargs.pop("font",("Malgun Gothic",10)),**kwargs)
    def button(self,parent,text,command,primary=False,**kwargs):
        return tk.Button(parent,text=text,command=command,background=ACCENT if primary else PANEL,foreground=BG if primary else FG,
                         activebackground="#a9d74e" if primary else "#343741",activeforeground=BG if primary else FG,
                         relief="flat",bd=0,padx=14,pady=10,font=("Malgun Gothic",10,"bold"),cursor="hand2",**kwargs)
    def entry(self,parent,var,show=None):
        return tk.Entry(parent,textvariable=var,show=show or "",bg=PANEL,fg=FG,insertbackground=FG,relief="flat",
                        font=("Malgun Gothic",12),highlightthickness=1,highlightbackground=LINE,highlightcolor=ACCENT)
    def check(self,parent,text,var):
        return tk.Checkbutton(parent,text=text,variable=var,bg=BG,fg=MUTED,selectcolor=PANEL,
            activebackground=BG,activeforeground=FG,font=("Malgun Gothic",10),bd=0)
    def heading(self,parent,title,detail):
        self.label(parent,title,font=("Malgun Gothic",18,"bold")).pack(anchor="w",pady=(3,5))
        self.label(parent,detail,fg=MUTED,font=("Malgun Gothic",10),wraplength=750,justify="left").pack(anchor="w",pady=(0,20))
    def build(self):
        self.columnconfigure(0,weight=1);self.rowconfigure(2,weight=1)
        header=tk.Frame(self,bg=BG);header.grid(row=0,column=0,sticky="ew",padx=30,pady=(22,12))
        self.label(header,"▥  popover",fg=ACCENT,font=("Segoe UI",24,"bold")).pack(side="left")
        self.label(header,"MP3 + LRC",fg=MUTED,font=("Segoe UI",12,"bold")).pack(side="right")
        nav=tk.Frame(self,bg=BG);nav.grid(row=1,column=0,sticky="ew",padx=30,pady=(0,12));self.step_labels=[]
        for i,name in enumerate(["1  음원·가사 준비","2  싱크 확인","3  번역·저장"]):
            nav.columnconfigure(i,weight=1)
            label=self.label(nav,name,bg=PANEL,font=("Malgun Gothic",11,"bold"),pady=10)
            label.grid(row=0,column=i,sticky="ew",padx=(0,5));self.step_labels.append(label)
        self.body=tk.Frame(self,bg=BG);self.body.grid(row=2,column=0,sticky="nsew",padx=30,pady=(8,0))
        footer=tk.Frame(self,bg=BG);footer.grid(row=3,column=0,sticky="ew",padx=30,pady=(10,20));footer.columnconfigure(0,weight=1)
        self.status_label=self.label(footer,textvariable=self.status,fg=MUTED,wraplength=780,justify="left",anchor="w")
        self.status_label.grid(row=0,column=0,sticky="ew")
        style=ttk.Style(self);style.theme_use("clam")
        style.configure("Horizontal.TProgressbar",troughcolor=PANEL,background=ACCENT,bordercolor=PANEL,lightcolor=ACCENT,darkcolor=ACCENT)
        self.progress=ttk.Progressbar(footer,mode="indeterminate");self.progress.grid(row=1,column=0,sticky="ew",pady=(8,0))
    def show(self,stage):
        self.stage=stage
        for child in self.body.winfo_children():child.destroy()
        for i,label in enumerate(self.step_labels):
            label.configure(bg=ACCENT if i==min(stage,2) else PANEL,fg=BG if i==min(stage,2) else (FG if i<stage else MUTED))
        if stage==0:self.screen_prepare()
        elif stage==1:self.screen_sync()
        elif stage==2:self.screen_save()
        else:self.screen_done()
    def screen_prepare(self):
        bottom=tk.Frame(self.body,bg=BG);bottom.pack(side="bottom",fill="x",pady=(10,0))
        self.primary=self.button(bottom,"가사 매칭 → MP3 준비",self.start_prepare,True)
        self.primary.pack(side="right",ipadx=10)
        self.heading(self.body,"음원과 싱크 가사를 준비하세요","Genie 가사를 먼저 확인합니다. MP3가 정상 준비될 때까지 AI 번역은 실행하지 않습니다.")
        self.label(self.body,"YouTube 주소",font=("Malgun Gothic",11,"bold")).pack(anchor="w")
        entry=self.entry(self.body,self.url);entry.pack(fill="x",ipady=12,pady=(6,13));entry.focus_set()
        self.check(self.body,"다운로드 권한이 있는 영상입니다.",self.authorized).pack(anchor="w")
        local=tk.Frame(self.body,bg=BG);local.pack(fill="x",pady=(8,9))
        self.button(local,"이미 보유한 MP3 선택",self.choose_audio).pack(side="left")
        self.local_label=self.label(local,Path(self.local_audio.get()).name if self.local_audio.get() else "선택하지 않으면 YouTube 음원을 준비합니다.",fg=MUTED)
        self.local_label.pack(side="left",padx=10)
        self.button(self.body,"가사 검색 옵션 ▾",self.toggle_advanced).pack(anchor="w",pady=(5,0))
        self.advanced_frame=tk.Frame(self.body,bg=BG)
        self.match_status=self.label(self.body,textvariable=self.match_label,fg=FG,font=("Malgun Gothic",10),wraplength=700,justify="left")
        self.match_status.pack(anchor="w",pady=(12,4))
        if self.advanced:self.render_advanced()
    def toggle_advanced(self):
        self.advanced=not self.advanced
        if self.advanced:self.render_advanced()
        else:
            self.advanced_frame.pack_forget()
            for x in self.advanced_frame.winfo_children():x.destroy()
    def render_advanced(self):
        self.advanced_frame.pack(fill="x",pady=8,before=self.match_status)
        for x in self.advanced_frame.winfo_children():x.destroy()
        self.label(self.advanced_frame,"Genie 검색어 직접 지정 (선택)",fg=MUTED).pack(anchor="w")
        self.entry(self.advanced_frame,self.query).pack(fill="x",ipady=5,pady=4)
        row=tk.Frame(self.advanced_frame,bg=BG);row.pack(fill="x",pady=3)
        self.button(row,"LRC 직접 선택",self.choose_lrc).pack(side="left")
        self.manual_label=self.label(row,Path(self.manual.get()).name if self.manual.get() else "기본값: Genie 자동 검색",fg=MUTED)
        self.manual_label.pack(side="left",padx=8)
    def choose_audio(self):
        if self.busy:return
        p=filedialog.askopenfilename(filetypes=[("MP3","*.mp3")])
        if p:self.local_audio.set(p);self.local_label.configure(text=Path(p).name)
    def choose_lrc(self):
        if self.busy:return
        p=filedialog.askopenfilename(filetypes=[("LRC","*.lrc")])
        if p:self.manual.set(p);self.manual_label.configure(text=Path(p).name)
    def start_prepare(self):
        if self.busy:return
        if not self.url.get().strip():messagebox.showinfo("Popover","YouTube 주소를 입력해주세요.");return
        if not self.local_audio.get() and not self.authorized.get():
            messagebox.showinfo("Popover","다운로드 권한을 확인하거나 보유한 MP3를 선택해주세요.");return
        options={"url":self.url.get().strip(),"query":self.query.get().strip(),"manual_lrc":self.manual.get(),
                 "local_mp3":self.local_audio.get(),"authorized":self.authorized.get()}
        identity=(options["url"],options["query"],options["manual_lrc"])
        existing=self.song if self.matched_options==identity and self.song else None
        if existing:
            # Retry only the audio stage after a download failure, retain the Genie match.
            existing.pop("audio",None);existing.pop("duration",None)
        else:
            self.song=None;self.match_label.set("");self.matched_options=None
        self.player.close()
        if self.temp:self.temp.cleanup()
        self.temp=tempfile.TemporaryDirectory(prefix="popover-")
        directory=Path(self.temp.name)
        self.begin()
        def work():
            try:
                song=existing or match_lyrics(options,self.say)
                self.events.put(("matched",(song,identity)))
                song.update(prepare_audio(song,options,directory,self.say))
                self.events.put(("prepared",song))
            except Exception as exc:self.events.put(("error",str(exc)))
        threading.Thread(target=work,daemon=True).start()
    def screen_sync(self):
        bottom=tk.Frame(self.body,bg=BG);bottom.pack(side="bottom",fill="x",pady=(2,0))
        self.button(bottom,"← 다른 곡 준비",self.back_prepare).pack(side="left")
        self.primary=self.button(bottom,"싱크 확인 완료 → 번역",self.to_save,True);self.primary.pack(side="right")
        song=self.song
        self.heading(self.body,"가사 싱크를 확인하세요",f"{song['artist']} · {song['title']}   |   Genie {len(song['lines'])}개 구절 · MP3 검증 완료")
        player_box=tk.Frame(self.body,bg=PANEL,padx=14,pady=10);player_box.pack(fill="x",pady=(0,8))
        row=tk.Frame(player_box,bg=PANEL);row.pack(fill="x")
        self.button(row,"▶  재생 / 일시정지",self.toggle).pack(side="left")
        self.label(row,textvariable=self.clock,bg=PANEL,fg=FG,font=("Segoe UI",11,"bold")).pack(side="right")
        self.timeline=tk.Scale(player_box,from_=0,to=max(1,song["duration"]),resolution=.1,orient="horizontal",
            variable=self.seek_var,showvalue=False,bg=PANEL,fg=FG,highlightthickness=0,troughcolor=LINE,activebackground=ACCENT,sliderrelief="flat",sliderlength=18)
        self.timeline.pack(fill="x",pady=(5,0));self.timeline.bind("<ButtonPress-1>",lambda e:setattr(self,"dragging",True));self.timeline.bind("<ButtonRelease-1>",self.seek_release)
        box=tk.Frame(self.body,bg=PANEL);box.columnconfigure(0,weight=1);box.rowconfigure(0,weight=1)
        self.listbox=tk.Listbox(box,bg=PANEL,fg=FG,selectbackground="#415729",selectforeground=FG,
            font=("Malgun Gothic",11),relief="flat",highlightthickness=0,exportselection=False,height=9,activestyle="none")
        self.listbox.grid(row=0,column=0,sticky="nsew",padx=(8,0),pady=7)
        scroll=ttk.Scrollbar(box,orient="vertical",command=self.listbox.yview);scroll.grid(row=0,column=1,sticky="ns");self.listbox.configure(yscrollcommand=scroll.set)
        self.listbox.bind("<Double-Button-1>",lambda e:self.seek_selected())
        self.refresh_list()
        actions=tk.Frame(self.body,bg=BG);actions.pack(side="bottom",fill="x")
        self.button(actions,"구절로 이동",self.seek_selected).pack(side="left")
        self.button(actions,"선택 구절부터 현재 시간에 맞춤",self.align,True).pack(side="left",padx=6)
        self.button(actions,"전체 −0.25초",lambda:self.nudge(-.25)).pack(side="left",padx=(7,2))
        self.button(actions,"+0.25초",lambda:self.nudge(.25)).pack(side="left")
        self.button(actions,"초기화",self.reset_sync).pack(side="right")
        self.label(self.body,"가사가 먼저 나오거나 늦으면 전체 시간을 조정하거나, 구절을 선택해 현재 재생 위치에 맞추세요.",fg=MUTED,wraplength=750,justify="left").pack(side="bottom",anchor="w",pady=7)
        box.pack(fill="both",expand=True,pady=(0,8))
    def refresh_list(self,index=None):
        if index is None:
            selected=self.listbox.curselection();index=selected[0] if selected else 0
        self.listbox.delete(0,"end")
        for line in self.song["lines"]:self.listbox.insert("end",timestamp(line["start"])+"    "+line["english"])
        if self.song["lines"]:
            index=min(index,len(self.song["lines"])-1);self.listbox.selection_set(index);self.listbox.see(index)
    def selected(self):
        value=self.listbox.curselection()
        if not value:raise RuntimeError("가사를 먼저 선택해주세요.")
        return value[0]
    def seek_selected(self):
        try:self.player.seek(round(self.song["lines"][self.selected()]["start"]*1000))
        except Exception as exc:self.status.set(str(exc))
    def toggle(self):
        try:self.player.toggle()
        except Exception as exc:self.status.set(str(exc))
    def seek_release(self,event=None):
        self.dragging=False
        try:self.player.seek(round(self.seek_var.get()*1000))
        except Exception as exc:self.status.set(str(exc))
    def align(self):
        try:
            index=self.selected();self.song["lines"]=shift_from(self.song["lines"],index,self.player.position()/1000)
            self.refresh_list(index);self.status.set("선택한 구절부터 싱크를 맞췄습니다.")
        except Exception as exc:self.status.set(str(exc))
    def nudge(self,delta):
        try:
            self.song["lines"]=shift_from(self.song["lines"],0,self.song["lines"][0]["start"]+delta)
            self.refresh_list();self.status.set(f"전체 싱크 {delta:+.2f}초 조정")
        except Exception as exc:self.status.set(str(exc))
    def reset_sync(self):
        self.song["lines"]=[dict(line) for line in self.song["original"]];self.refresh_list();self.status.set("초기 Genie 타이밍으로 복구했습니다.")
    def back_prepare(self):
        self.player.close();self.song=None;self.matched_options=None;self.match_label.set("");self.show(0);self.status.set("새 곡을 준비하세요.")
    def to_save(self):
        try:
            if self.player.opened:self.player.pause()
        except Exception:pass
        self.show(2);self.status.set("싱크가 확정됐습니다. 번역 및 저장을 실행하세요.")
    def screen_save(self):
        bottom=tk.Frame(self.body,bg=BG);bottom.pack(side="bottom",fill="x",pady=(12,0))
        self.button(bottom,"← 싱크 다시 확인",self.back_sync).pack(side="left")
        self.primary=self.button(bottom,"Terra 번역 후 저장",self.start_save,True);self.primary.pack(side="right",ipadx=12)
        self.heading(self.body,"번역하고 저장하세요",f"{self.song['artist']} · {self.song['title']}  |  MP3 검증·싱크 확인 완료")
        badge=tk.Frame(self.body,bg=PANEL,padx=14,pady=12);badge.pack(fill="x",pady=(0,18))
        self.label(badge,"GPT-5.6 Terra",bg=PANEL,fg=ACCENT,font=("Segoe UI",14,"bold")).pack(side="left")
        self.label(badge,"영어 + 한글 번역만 · 학습 노트 없음",bg=PANEL,fg=MUTED).pack(side="right")
        self.label(self.body,"OpenAI API 키",font=("Malgun Gothic",11,"bold")).pack(anchor="w")
        self.entry(self.body,self.key,"•").pack(fill="x",ipady=8,pady=(5,2))
        self.label(self.body,"기존 서버 키를 사용하는 경우 비워두세요. 입력값은 로컬 파일에 저장하지 않습니다.",fg=MUTED,font=("Malgun Gothic",9)).pack(anchor="w",pady=(0,12))
        self.label(self.body,"저장 폴더",font=("Malgun Gothic",11,"bold")).pack(anchor="w")
        row=tk.Frame(self.body,bg=BG);row.pack(fill="x",pady=(5,12));self.entry(row,self.folder).pack(side="left",fill="x",expand=True,ipady=7)
        self.button(row,"폴더 선택",lambda:self.folder.set(filedialog.askdirectory(initialdir=self.folder.get()) or self.folder.get())).pack(side="left",padx=(8,0))
        self.label(self.body,"저장 형식",font=("Malgun Gothic",11,"bold")).pack(anchor="w")
        row=tk.Frame(self.body,bg=BG);row.pack(fill="x",pady=(4,6))
        for text,value in [("MP3 + LRC","both"),("LRC만","lrc")]:
            tk.Radiobutton(row,text=text,variable=self.output_mode,value=value,bg=BG,fg=FG,selectcolor=PANEL,
                activebackground=BG,activeforeground=FG,font=("Malgun Gothic",11)).pack(side="left",padx=(0,14))
        self.check(self.body,"한 줄 호환 모드 (두 줄 가사가 누락되는 플레이어용)",self.inline).pack(anchor="w")
    def back_sync(self):
        if not self.busy:self.show(1)
    def start_save(self):
        if self.busy:return
        if not self.folder.get().strip():messagebox.showinfo("Popover","저장 폴더를 선택해주세요.");return
        folder,key,inline,include=self.folder.get(),self.key.get().strip(),self.inline.get(),self.output_mode.get()=="both"
        self.begin()
        def work():
            try:self.events.put(("saved",save_song(self.song,folder,key,inline,include,self.say)))
            except Exception as exc:self.events.put(("error",str(exc)))
        threading.Thread(target=work,daemon=True).start()
    def screen_done(self):
        self.heading(self.body,"저장 완료","MP3와 LRC 파일의 이름을 같게 유지하고 휴대폰의 동일 폴더에 넣으세요.")
        for label,key in [("MP3","mp3"),("LRC","lrc")]:
            path=self.result.get(key)
            if path:
                row=tk.Frame(self.body,bg=PANEL,padx=14,pady=16);row.pack(fill="x",pady=5)
                self.label(row,label,bg=PANEL,fg=ACCENT,font=("Segoe UI",13,"bold")).pack(side="left")
                self.label(row,path.name,bg=PANEL,wraplength=660,justify="left").pack(side="left",padx=15)
        self.button(self.body,"저장 폴더 열기",lambda:os.startfile(str(self.result["lrc"].parent)),True).pack(anchor="e",pady=12)
        self.primary=self.button(self.body,"새 곡 준비",self.back_prepare);self.primary.pack(anchor="e")
    def say(self,msg):self.events.put(("status",msg))
    def begin(self):
        self.busy=True;self.primary.configure(state="disabled");self.progress.start(12)
    def finish(self):
        self.busy=False;self.progress.stop()
        try:self.primary.configure(state="normal")
        except Exception:pass
    def poll(self):
        try:
            while True:
                kind,value=self.events.get_nowait()
                if kind=="status":self.status.set(value)
                elif kind=="matched":
                    self.song,self.matched_options=value
                    self.match_label.set(f"Genie 매칭 완료: {self.song['artist']} · {self.song['title']} ({len(self.song['lines'])}개 구절)")
                elif kind=="prepared":
                    self.finish();self.song=value;self.song["original"]=[dict(x) for x in value["lines"]]
                    preview_error=None
                    try:self.player.open(value["audio"],value["duration"])
                    except Exception as exc:preview_error=str(exc)
                    self.show(1);self.status.set("MP3 검증 완료. 가사 싱크를 확인해주세요." if not preview_error else "MP3 검증 완료, 미리 듣기 오류: "+preview_error)
                elif kind=="saved":
                    self.finish();self.result=value;self.player.close();self.show(3);self.status.set("저장이 완료되었습니다.")
                elif kind=="error":
                    self.finish();self.status.set("실패: "+value)
                    if self.stage==0 and self.song:self.primary.configure(text="MP3 다시 준비 (가사 유지)")
                    messagebox.showerror("Popover",value)
        except queue.Empty:pass
        if self.stage==1 and self.player.opened:
            try:
                position=self.player.position()/1000;total=self.song["duration"]
                def fmt(t):return f"{int(t)//60}:{int(t)%60:02d}"
                self.clock.set(fmt(position)+" / "+fmt(total))
                if not self.dragging:self.seek_var.set(position)
            except Exception:pass
        self.after(150,self.poll)
    def closing(self):
        if self.busy:
            messagebox.showinfo("Popover","작업이 끝난 뒤 종료해주세요.");return
        self.player.close()
        if self.temp:self.temp.cleanup()
        self.destroy()

if __name__=="__main__":
    App().mainloop()
