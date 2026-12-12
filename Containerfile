# Agent box: one shared Linux desktop with Chromium for AI agents.
# Virtual screen and web viewer via KasmVNC + light window manager (Openbox)
# + taskbar (tint2) + Chromium + KeePassXC + xdotool. Chromium also exposes CDP
# so agents can use Playwright.
FROM docker.io/library/debian:trixie-slim
LABEL agent-box=true org.opencontainers.image.source=https://github.com/kdpa-llc/agent-box

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 XAUTHORITY=/home/agent/.Xauthority
ARG KASMVNC_VERSION=1.5.2
RUN apt-get update && apt-get install -y --no-install-recommends \
      curl openbox tint2 keepassxc-minimal \
      chromium xdotool scrot socat iproute2 procps ca-certificates python3-websocket earlyoom \
      fonts-liberation fonts-dejavu-core fonts-noto-color-emoji xterm \
    && arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) sha="6ed957163275088a5ce52b525f82f145014e3289699d576ce26745a4249407f8" ;; \
         arm64) sha="904615b506c517242f3da3ff2eacd349013fc8cdb2dc205e5e4dad4ec6f62fa9" ;; \
         *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
       esac \
    && curl -fsSL "https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_debian_trixie_${KASMVNC_VERSION}_${arch}.deb" -o /tmp/kasmvnc.deb \
    && echo "${sha}  /tmp/kasmvnc.deb" | sha256sum -c - \
    && apt-get install -y --no-install-recommends /tmp/kasmvnc.deb \
    && rm -rf /tmp/kasmvnc.deb /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*

# Chromium policies:
# - passwords live in one place (the box's KeePassXC vault), not in Chromium's own store;
# - downloads go to the box's storage, where `agent-box files` and `get` find them,
#   without asking where to save;
# - it reopens the last session at start, which also keeps session-only logins.
RUN mkdir -p /etc/chromium/policies/managed \
    && printf '%s\n' '{"PasswordManagerEnabled": false, "DownloadDirectory": "/data/Downloads",' \
         ' "PromptForDownloadLocation": false, "RestoreOnStartup": 1}' \
         > /etc/chromium/policies/managed/agent-box.json

RUN useradd -m -u 1000 -s /bin/bash agent && usermod -aG ssl-cert agent && mkdir -p /data && chown agent:agent /data
COPY entrypoint.sh box-quit-browser box-vault box-type box-tidy box-viewer /usr/local/bin/
RUN chmod 755 /usr/local/bin/entrypoint.sh /usr/local/bin/box-quit-browser /usr/local/bin/box-vault \
      /usr/local/bin/box-type /usr/local/bin/box-tidy /usr/local/bin/box-viewer
# Taskbar with a "Passwords" button, KeePassXC settings (no tray, no update
# checks, never locks by itself, saves after every change), and KasmVNC config.
COPY desktop/tint2rc /etc/xdg/tint2/agent-box.tint2rc
COPY desktop/agent-box-passwords.desktop /usr/share/applications/
COPY desktop/keepassxc.ini /etc/agent-box/keepassxc.ini
COPY desktop/kasmvnc.yaml /etc/kasmvnc/kasmvnc.yaml

# The pinned viewer binds this callback once per RFB connection. Check the
# hook before patching, so a changed upstream bundle fails the image build.
COPY desktop/kasm-paste.js /tmp/kasm-paste.js
RUN python3 -c 'from pathlib import Path; \
    bundle, = Path("/usr/share/kasmvnc/www/assets").glob("ui-*.js"); \
    source = bundle.read_text(); \
    hook = "this._keyboard.onkeyevent=this._handleKeyEvent.bind(this)"; \
    assert source.count(hook) == 1, "KasmVNC keyboard callback changed"; \
    patched = source.replace(hook, "this._keyboard.onkeyevent=agentBoxPaste(this,this._handleKeyEvent.bind(this))"); \
    bundle.write_text(patched + "\n" + Path("/tmp/kasm-paste.js").read_text())' \
    && rm /tmp/kasm-paste.js

WORKDIR /home/agent
EXPOSE 6080 9223
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
