# Popover Desktop 2.0 (Windows)

웹 학습 화면과 별도로 실행하는 MP3·영한 LRC 다운로드 프로그램입니다.

1. YouTube 영상 정보 및 Genie 싱크 가사를 확인합니다. AI를 사용하지 않습니다.
2. 로컬 yt-dlp로 MP3를 준비하거나 이미 보유한 MP3를 선택합니다. FFprobe로 음원 형식을 검사하고 FFmpeg로 디코딩 검증합니다. 실패하면 가사 매칭은 유지하고 음원만 재시도합니다.
3. MP3를 재생하며 가사 싱크를 확인합니다. 선택된 구절 이후 시간 조정, 전체 +/- 0.25초 조정, 초기화가 가능합니다.
4. 싱크가 확정된 후 GPT-5.6 Terra만 사용하여 기존 전체 문맥 기반 배치 번역을 수행합니다. AI 문장 재구성, 숙어/학습 노트 생성은 하지 않습니다. 번역이 중간에 실패하면 기존 완료 구간을 재사용합니다.
5. 동일 파일명의 MP3 + LRC 또는 LRC 단독을 저장합니다. 두 줄 및 한 줄 호환 모드를 제공합니다.

다운로드 권한이 있는 영상만 추출하세요. FFmpeg와 ffprobe, yt-dlp가 PATH에 필요합니다. 이미 보유한 MP3를 사용하면 yt-dlp가 필요하지 않습니다. API 키는 저장하지 않으며 기존 Popover API에 HTTPS로 전달됩니다. 인터넷 연결이 필요합니다.

## 실행

Python 3.10 이상, Tkinter가 있는 Windows에서:

```powershell
python -m pip install pygame-ce
python desktop/Popover_Desktop.pyw
```

## EXE 빌드

```powershell
python -m pip install pyinstaller pygame-ce
python -m PyInstaller --onefile --windowed --name PopoverDesktop desktop/Popover_Desktop.pyw
```

별도 코드 서명은 포함하지 않습니다.
