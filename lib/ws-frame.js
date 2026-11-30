// FEAT-21.4: минимальная zero-dep реализация RFC 6455 WebSocket (серверная сторона).
// Используется маршрутом /teleharness/api/terminal/ws; без внешних npm-пакетов.
import { createHash } from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 64 * 1024;

export function wsAcceptKey(secKey) {
  return createHash("sha1").update(String(secKey).trim() + WS_GUID).digest("base64");
}

export function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf ?? ""), "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function encodeWsText(text) {
  return encodeWsFrame(0x1, Buffer.from(String(text ?? ""), "utf8"));
}

export function encodeWsPong(payload = Buffer.alloc(0)) {
  return encodeWsFrame(0xA, payload);
}

export function encodeWsClose(code = 1000, reason = "") {
  const r = Buffer.from(String(reason).slice(0, 120), "utf8");
  const buf = Buffer.allocUnsafe(2 + r.length);
  buf.writeUInt16BE(code, 0);
  r.copy(buf, 2);
  return encodeWsFrame(0x8, buf);
}

/**
 * Upgrades an incoming HTTP socket to an RFC 6455 WebSocket connection.
 * Returns a lightweight wrapper { send(text), close(code, reason), onMessage(fn), onClose(fn) }
 * or null if the handshake headers are invalid.
 */
export function upgradeWebSocket(req, socket, head = Buffer.alloc(0)) {
  const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
  const key = String(req.headers["sec-websocket-key"] ?? "").trim();
  const ver = String(req.headers["sec-websocket-version"] ?? "").trim();
  if (upgrade !== "websocket" || !key || ver !== "13") return null;

  const accept = wsAcceptKey(key);
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      "\r\n",
  );
  socket.setNoDelay?.(true);

  let closed = false;
  let buf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragOpcode = null;
  let fragParts = [];
  const msgListeners = [];
  const closeListeners = [];

  const finish = () => {
    if (closed) return;
    closed = true;
    buf = Buffer.alloc(0);
    fragParts = [];
    for (const fn of closeListeners) {
      try {
        fn();
      } catch {}
    }
  };

  const sendRaw = (frame) => {
    if (closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(frame);
      return true;
    } catch {
      return false;
    }
  };

  const close = (code = 1000, reason = "") => {
    if (!closed) {
      sendRaw(encodeWsClose(code, reason));
      try {
        socket.end();
      } catch {}
      finish();
    }
  };

  const parseFrames = () => {
    while (buf.length >= 2 && !closed) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (!masked) {
        // RFC 6455: client frames MUST be masked
        close(1002, "unmasked frame");
        return;
      }

      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) {
          close(1009, "message too big");
          return;
        }
        payloadLen = Number(big);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD) {
        close(1009, "message too big");
        return;
      }

      const frameLen = offset + 4 + payloadLen;
      if (buf.length < frameLen) return;

      const mask = buf.subarray(offset, offset + 4);
      const data = Buffer.allocUnsafe(payloadLen);
      const rawStart = offset + 4;
      for (let i = 0; i < payloadLen; i += 1) {
        data[i] = buf[rawStart + i] ^ mask[i & 3];
      }
      buf = buf.subarray(frameLen);

      if (opcode === 0x8) {
        close(1000);
        return;
      }
      if (opcode === 0x9) {
        sendRaw(encodeWsPong(data));
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x0) {
        if (fragOpcode == null) continue;
        fragParts.push(data);
        if (fin) {
          const joined = Buffer.concat(fragParts);
          const text = joined.toString("utf8");
          fragOpcode = null;
          fragParts = [];
          for (const fn of msgListeners) fn(text);
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          const text = data.toString("utf8");
          for (const fn of msgListeners) fn(text);
        } else {
          fragOpcode = opcode;
          fragParts = [data];
        }
      }
    }
  };

  socket.on("data", (chunk) => {
    if (closed) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (buf.length > MAX_PAYLOAD * 2) {
      close(1009, "buffer overflow");
      return;
    }
    parseFrames();
  });
  socket.on("close", finish);
  socket.on("end", finish);
  socket.on("error", finish);

  if (buf.length > 0) parseFrames();

  return {
    get closed() {
      return closed;
    },
    send(text) {
      return sendRaw(encodeWsText(text));
    },
    close,
    onMessage(fn) {
      msgListeners.push(fn);
    },
    onClose(fn) {
      closeListeners.push(fn);
    },
  };
}
