import { Terminal } from "/terminal-assets/xterm.mjs";
import { FitAddon } from "/terminal-assets/addon-fit.mjs";

function terminalDocument() {
  const nonce = document.getElementById("app-script").nonce;
  // xterm generates styles for terminal dimensions and colors. Authorize only its style elements.
  return new Proxy(document, {
    get(target, property) {
      if (property === "createElement") {
        return (tag, options) => {
          const element = target.createElement(tag, options);
          if (tag === "style") element.nonce = nonce;
          return element;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function openTerminal(profile, screen, onStatus) {
  const terminal = new Terminal({
    documentOverride: terminalDocument(),
    cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: 14,
    scrollback: 3000,
    screenReaderMode: true,
    theme: { background: "#0b1221", foreground: "#f8fafc", cursor: "#6ee7a0" },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(screen);
  fit.fit();
  const endpoint = new URL("/api/terminal", location.href);
  endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  endpoint.search = new URLSearchParams({
    profile,
    cols: terminal.cols,
    rows: terminal.rows,
  });
  const socket = new WebSocket(endpoint);
  socket.binaryType = "arraybuffer";
  const encoder = new TextEncoder();
  let ready = false;
  let disposed = false;
  const send = (data) => {
    if (!ready || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 4 * 1024 * 1024) {
      onStatus("Terminal input buffer full. Reopen the terminal.", false);
      socket.close();
      return;
    }
    socket.send(data);
  };
  const onSize = ({ cols, rows }) =>
    send(JSON.stringify({ type: "resize", cols, rows }));
  terminal.onData((data) => {
    const bytes = encoder.encode(data);
    for (let offset = 0; offset < bytes.length; offset += 32768)
      send(bytes.subarray(offset, offset + 32768));
  });
  terminal.onResize(onSize);
  const resize = () => {
    if (screen.clientWidth && screen.clientHeight) fit.fit();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(screen);
  socket.onmessage = ({ data }) => {
    if (disposed) return;
    if (data instanceof ArrayBuffer) terminal.write(new Uint8Array(data));
    else if (JSON.parse(data).type === "ready") {
      ready = true;
      onStatus("SSH terminal connected", true);
      onSize(terminal);
      if (screen.clientWidth) terminal.focus();
    }
  };
  socket.onclose = (event) => {
    ready = false;
    if (disposed) return;
    observer.disconnect();
    onStatus(
      event.reason || "Terminal closed. Open a new session to reconnect.",
      false,
    );
  };
  return {
    dispose() {
      disposed = true;
      observer.disconnect();
      socket.close();
      terminal.dispose();
    },
  };
}
