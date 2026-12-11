@echo off
rem Builds Gabo.exe (the desktop app for Windows 10/11) in the application folder.
rem Needs Python 3.9 or later (python.org, tick "Add python.exe to PATH") and the Internet once.
cd /d "%~dp0\.."
python -m pip install --upgrade pywebview pyinstaller || goto :error
python server.py --prepare || goto :error
python -m PyInstaller --noconfirm --clean --windowed --onefile --name Gabo --icon desktop\gabo.ico ^
  --paths . --hidden-import server --distpath . --workpath tmp\build --specpath tmp\build desktop\gabo_desktop.py || goto :error
echo.
echo Done: Gabo.exe is in %CD%
echo Double-click it to open Gabo in its own window.
pause
exit /b 0
:error
echo.
echo The build failed (see the messages above).
pause
exit /b 1
