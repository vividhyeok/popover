# Popover Desktop (Windows)

전용 다운로드 프로그램. 웹 학습 화면과 별개로 실행합니다.

- YouTube URL → 기존 Popover API로 영상 정보 조회 → Genie 동기 가사 조회
- 기존 AI 문장 정리, 8구절 단위 전체 문맥 번역, GPT-6 Astra 기본값
- MP3 + LRC 또는 LRC 단독 저장; 로컬 yt-dlp/FFmpeg/ffprobe 사용
- 권한을 가진 음원에만 MP3 추출을 사용하세요.
- 두 줄 LRC와 한 줄 호환 LRC, 구절 선택 및 재생 위치 기준 전체 싱크 보정.
- API 키는 디스크에 저장하지 않고 기존 Popover API에 HTTPS로 전달합니다. API 요청은 인터넷 연결을 사용합니다.
- Genie 음원이 영상과 다른 편집본이면 추가 수동 싱크 조정이 필요할 수 있습니다.

## 실행
Windows에서 Python 3.10+ 및 Tkinter가 있으면 `python desktop/Popover_Desktop.pyw`로 실행할 수 있습니다.
MP3 다운로드는 PATH에 yt-dlp, FFmpeg, ffprobe가 필요합니다. LRC만 저장하는 경우에는 필요하지 않습니다.

## EXE 빌드
```powershell
python -m pip install pyinstaller
python -m PyInstaller --onefile --windowed --name PopoverDesktop desktop/Popover_Desktop.pyw
```

실행 파일은 dist/PopoverDesktop.exe에 생성됩니다. 별도의 코드 서명은 포함하지 않습니다.
