import { WebSocket, WebSocketServer } from "ws";

const queueLimit = 4 * 1024 * 1024;
const validSize = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max;

export function installTerminal(server, authorize) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 128 * 1024,
  });
  server.on("upgrade", (request, socket, head) => {
    let url;
    try {
      url = new URL(request.url, "http://127.0.0.1");
    } catch {
      socket.destroy();
      return;
    }
    const client = url.pathname === "/api/terminal" && authorize(request, url);
    if (!client) {
      socket.end(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    if (sockets.clients.size >= 8) {
      socket.end(
        "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    const cols = Number(url.searchParams.get("cols"));
    const rows = Number(url.searchParams.get("rows"));
    sockets.handleUpgrade(request, socket, head, (ws) =>
      openShell(client, ws, {
        cols: validSize(cols, 2, 1000) ? cols : 80,
        rows: validSize(rows, 1, 500) ? rows : 24,
        term: "xterm-256color",
      }),
    );
  });
}

function openShell(client, ws, window) {
  let channel;
  const disconnect = () => ws.close(1000, "SSH session ended");
  client.once("close", disconnect);
  ws.once("close", () => {
    client.removeListener("close", disconnect);
    channel?.close();
  });
  ws.on("error", () => ws.terminate());
  ws.on("message", (data, binary) => {
    if (!channel) return;
    if (binary) {
      if (channel.writableLength + data.length > queueLimit)
        ws.close(1009, "Terminal input buffer full");
      else channel.write(data);
      return;
    }
    try {
      const { type, cols, rows } = JSON.parse(data.toString());
      if (
        type === "resize" &&
        validSize(cols, 2, 1000) &&
        validSize(rows, 1, 500)
      )
        channel.setWindow(rows, cols, 0, 0);
    } catch {
      ws.close(1003, "Invalid terminal message");
    }
  });
  client.shell(window, (error, stream) => {
    if (ws.readyState !== WebSocket.OPEN) {
      stream?.close();
      return;
    }
    if (error) {
      ws.close(1011, "SSH server refused the terminal");
      return;
    }
    channel = stream;
    const forward = (chunk) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount + chunk.length > queueLimit)
        ws.close(1009, "Terminal output buffer full");
      else ws.send(chunk, { binary: true });
    };
    stream.on("data", forward);
    stream.stderr.on("data", forward);
    stream.once("close", disconnect);
    stream.once("error", () =>
      ws.close(1011, "SSH terminal closed unexpectedly"),
    );
    ws.send(JSON.stringify({ type: "ready" }));
  });
}
