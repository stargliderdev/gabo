"""Gabo - Gestão de Coleções as a desktop application (Windows 10/11, also macOS and Linux).

The same local server as start.bat / start.command, shown in its own window (Microsoft Edge
WebView2 on Windows) instead of the web browser. The pages, etc/ and db/ live next to Gabo.exe,
exactly as in the normal installation, so both ways of starting share the same data.

Run from the source:   pip install pywebview   then   python desktop/gabo_desktop.py
Build Gabo.exe:        desktop/build_windows.bat   (or the GitHub Actions workflow)
"""
import os
import sys
import threading

# when run from the source, server.py is one folder up
HERE = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
sys.path.insert(0, os.path.dirname(HERE) if os.path.basename(HERE) == "desktop" else HERE)
os.environ.setdefault("LIBRARY_OPEN_BROWSER", "no")

import webview   # noqa: E402  (pywebview)
import server    # noqa: E402


def main():
    httpd, url = server.start_server(open_browser=False)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    title = "Gabo - Gestão de Coleções"
    try:
        import re
        with open(os.path.join(server.ROOT, "etc", "config.js"), encoding="utf-8") as f:
            m = re.search(r'appName:\s*"([^"]+)"', f.read())
            if m:
                title = m.group(1)
    except OSError:
        pass

    # downloads (backups, exports, PDF) go to the user's Downloads folder; links to other sites
    # (wook.pt, Wikipedia, web search) open in the normal browser
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    window = webview.create_window(title, url, width=1400, height=900, min_size=(900, 600),
                                   confirm_close=False, text_select=True)

    def stop():
        # the ⏻ button in the app: close the window, which ends the program
        try:
            window.destroy()
        except Exception:
            os._exit(0)

    server.on_shutdown = stop
    store = os.path.join(server.ROOT, "tmp", "webview")
    os.makedirs(store, exist_ok=True)
    webview.start(private_mode=False, storage_path=store)
    # window closed: stop the server (pending scheduled backups simply wait for the next start)
    try:
        httpd.shutdown()
    except Exception:
        pass
    os._exit(0)


if __name__ == "__main__":
    main()
