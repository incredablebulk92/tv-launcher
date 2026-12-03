/*
 * TV Launcher Test - TizenBrew service
 *
 * Runs inside TizenBrew's on-TV Node.js service. It gives the launcher page a
 * small local HTTP API (127.0.0.1:8095 only) that talks to the TV's own
 * remote-control interface (ports 8001/8002) to send keys such as KEY_HDMI2,
 * list installed apps and launch apps.
 *
 * Written in ES5 with no npm dependencies, because older Tizen TVs ship an
 * old Node.js version and TizenBrew loads this file straight from the CDN.
 */

var http = require('http');
var net = require('net');
var tls = require('tls');
var crypto = require('crypto');
var fs = require('fs');
var urlLib = require('url');

var CFG = (typeof TVL_CONFIG !== 'undefined' && TVL_CONFIG) ? TVL_CONFIG : {};
var SERVICE_PORT = CFG.servicePort || 8095;
var TV_HOST = CFG.tvHost || '127.0.0.1';
var TV_PLAIN_PORT = CFG.tvPlainPort || 8001;
var TV_SECURE_PORT = CFG.tvSecurePort || 8002;
var TOKEN_FILE = CFG.tokenFile || '/home/owner/share/tvLauncherToken.json';
var CLIENT_NAME = 'TV Launcher';
var startedAt = new Date().toISOString();
var logLines = [];

function log(msg) {
  var line = new Date().toISOString().substr(11, 8) + ' ' + msg;
  logLines.push(line);
  if (logLines.length > 200) logLines.shift();
  try { console.log('[tv-launcher] ' + msg); } catch (e) { /* ignore */ }
}

/* ---------- Buffer helpers that work on old and new Node ---------- */

function bufFrom(str) {
  if (typeof Buffer.from === 'function' && Buffer.from !== Uint8Array.from) {
    return Buffer.from(str, 'utf8');
  }
  return new Buffer(str, 'utf8');
}

function bufAlloc(n) {
  if (typeof Buffer.alloc === 'function') return Buffer.alloc(n);
  var b = new Buffer(n);
  b.fill(0);
  return b;
}

/* ---------- Pairing token (needed on the secure 8002 port) ---------- */

function readToken() {
  try {
    return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).token || '';
  } catch (e) {
    return '';
  }
}

function saveToken(token) {
  if (!token || token === readToken()) return;
  try {
    fs.writeFileSync(TOKEN_FILE, JSON.stringify({ token: token }));
    log('Saved pairing token');
  } catch (e) {
    log('Could not save token: ' + e.message);
  }
}

function forgetToken() {
  try { fs.unlinkSync(TOKEN_FILE); } catch (e) { /* not there */ }
  log('Pairing token removed');
}

/* ---------- Minimal WebSocket client (no external packages) ---------- */

function openTvSocket(port, handlers) {
  var secure = port === TV_SECURE_PORT;
  var path = '/api/v2/channels/samsung.remote.control?name=' +
    encodeURIComponent(bufFrom(CLIENT_NAME).toString('base64'));
  if (secure) {
    var tok = readToken();
    if (tok) path += '&token=' + encodeURIComponent(tok);
  }
  var wsKey = crypto.randomBytes(16).toString('base64');
  var buf = bufAlloc(0);
  var upgraded = false;
  var closed = false;
  var socket;

  function finish() {
    if (closed) return;
    closed = true;
    try { socket.destroy(); } catch (e) { /* ignore */ }
    if (handlers.onClose) handlers.onClose();
  }

  function sendFrame(opcode, payload) {
    if (closed) return;
    var len = payload.length;
    var header;
    if (len < 126) {
      header = bufAlloc(2);
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header = bufAlloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = bufAlloc(10);
      header[1] = 0x80 | 127;
      header.writeUInt32BE(0, 2);
      header.writeUInt32BE(len, 6);
    }
    header[0] = 0x80 | opcode;
    var mask = crypto.randomBytes(4);
    var masked = bufAlloc(len);
    for (var i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
    socket.write(Buffer.concat([header, mask, masked]));
  }

  function sendText(obj) {
    sendFrame(0x1, bufFrom(typeof obj === 'string' ? obj : JSON.stringify(obj)));
  }

  function parseFrames() {
    while (buf.length >= 2) {
      var opcode = buf[0] & 0x0f;
      var isMasked = (buf[1] & 0x80) !== 0;
      var len = buf[1] & 0x7f;
      var off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = buf.readUInt32BE(6);
        off = 10;
      }
      var maskKey = null;
      if (isMasked) {
        if (buf.length < off + 4) return;
        maskKey = buf.slice(off, off + 4);
        off += 4;
      }
      if (buf.length < off + len) return;
      var payload = buf.slice(off, off + len);
      if (maskKey) {
        var unmasked = bufAlloc(len);
        for (var i = 0; i < len; i++) unmasked[i] = payload[i] ^ maskKey[i % 4];
        payload = unmasked;
      }
      buf = buf.slice(off + len);

      if (opcode === 0x1) {
        var text = payload.toString('utf8');
        var obj = null;
        try { obj = JSON.parse(text); } catch (e) { /* not JSON */ }
        if (handlers.onMessage) handlers.onMessage(obj, text);
      } else if (opcode === 0x8) {
        finish();
        return;
      } else if (opcode === 0x9) {
        sendFrame(0xA, payload); // answer ping with pong
      }
    }
  }

  function onData(chunk) {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      var idx = buf.toString('binary').indexOf('\r\n\r\n');
      if (idx === -1) return;
      var head = buf.slice(0, idx).toString('utf8');
      buf = buf.slice(idx + 4);
      if (!/^HTTP\/1\.[01] 101/.test(head)) {
        if (handlers.onError) handlers.onError(new Error('WebSocket upgrade refused: ' + head.split('\r\n')[0]));
        finish();
        return;
      }
      upgraded = true;
      if (handlers.onOpen) handlers.onOpen();
    }
    parseFrames();
  }

  function onConnect() {
    socket.write(
      'GET ' + path + ' HTTP/1.1\r\n' +
      'Host: ' + TV_HOST + ':' + port + '\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Key: ' + wsKey + '\r\n' +
      'Sec-WebSocket-Version: 13\r\n\r\n'
    );
  }

  if (secure) {
    // The TV uses a self-signed certificate on its own loopback interface.
    socket = tls.connect({ host: TV_HOST, port: port, rejectUnauthorized: false }, onConnect);
  } else {
    socket = net.connect({ host: TV_HOST, port: port }, onConnect);
  }
  socket.on('data', onData);
  socket.on('error', function (e) {
    if (handlers.onError) handlers.onError(e);
    finish();
  });
  socket.on('close', finish);

  return {
    send: sendText,
    close: function () {
      try { sendFrame(0x8, bufAlloc(0)); } catch (e) { /* ignore */ }
      setTimeout(finish, 100);
    }
  };
}

/*
 * One connection to the TV's remote-control channel.
 * h.ready(send, done, msg) runs once the TV accepts us (ms.channel.connect).
 * h.event(msg, done) sees every later message.
 * cb(err, { port, events, extra }) is called exactly once.
 */
function tvSession(port, timeoutMs, h, cb) {
  var events = [];
  var finished = false;
  var conn = null;

  function done(err, extra) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (conn) conn.close();
    cb(err || null, { port: port, events: events, extra: extra === undefined ? null : extra });
  }

  var timer = setTimeout(function () {
    done(new Error('Timed out after ' + Math.round(timeoutMs / 1000) +
      's. If a pairing prompt appeared on the TV, accept it and try again.'));
  }, timeoutMs);

  conn = openTvSocket(port, {
    onOpen: function () { events.push('socket open'); },
    onMessage: function (msg, raw) {
      var ev = msg && msg.event ? msg.event : ('raw: ' + String(raw).substr(0, 80));
      events.push(ev);
      if (ev === 'ms.channel.connect') {
        if (msg.data && msg.data.token) saveToken(msg.data.token);
        h.ready(conn.send, done, msg);
      } else if (ev === 'ms.channel.unauthorized') {
        done(new Error('TV refused the connection (ms.channel.unauthorized). Check Device Connection Manager > Access Notification.'));
      } else if (ev === 'ms.channel.timeOut') {
        done(new Error('The pairing prompt on the TV was not answered in time (ms.channel.timeOut).'));
      } else if (h.event) {
        h.event(msg, done);
      }
    },
    onError: function (e) {
      events.push('error: ' + e.message);
      done(e);
    },
    onClose: function () {
      events.push('closed');
      done(new Error('Connection closed by the TV before the test finished.'));
    }
  });
}

/* ---------- Actions ---------- */

function sendKey(port, keyName, cb) {
  tvSession(port, 35000, {
    ready: function (send, done) {
      send({
        method: 'ms.remote.control',
        params: { Cmd: 'Click', DataOfCmd: keyName, Option: 'false', TypeOfRemote: 'SendRemoteKey' }
      });
      setTimeout(function () { done(null, 'sent ' + keyName); }, 600);
    }
  }, cb);
}

function getApps(port, cb) {
  tvSession(port, 35000, {
    ready: function (send, done) {
      send({ method: 'ms.channel.emit', params: { event: 'ed.installedApp.get', to: 'host' } });
      setTimeout(function () { done(new Error('The TV did not return an app list (ed.installedApp.get).')); }, 8000);
    },
    event: function (msg, done) {
      if (msg && msg.event === 'ed.installedApp.get') {
        var list = (msg.data && msg.data.data) || [];
        var apps = [];
        for (var i = 0; i < list.length; i++) {
          apps.push({ appId: list[i].appId, name: list[i].name, appType: list[i].app_type });
        }
        done(null, apps);
      }
    }
  }, cb);
}

function launchViaSocket(port, appId, actionType, cb) {
  tvSession(port, 35000, {
    ready: function (send, done) {
      send({
        method: 'ms.channel.emit',
        params: { event: 'ed.apps.launch', to: 'host', data: { appId: appId, action_type: actionType } }
      });
      setTimeout(function () { done(null, 'launch request sent (no reply from TV)'); }, 2500);
    },
    event: function (msg, done) {
      if (msg && msg.event === 'ed.apps.launch') done(null, { reply: msg.data });
    }
  }, cb);
}

function tvRest(method, path, cb) {
  var req = http.request({ host: TV_HOST, port: TV_PLAIN_PORT, path: path, method: method }, function (res) {
    var body = '';
    res.setEncoding('utf8');
    res.on('data', function (c) { body += c; });
    res.on('end', function () {
      var parsed = body;
      try { parsed = JSON.parse(body); } catch (e) { /* keep text */ }
      cb(res.statusCode >= 200 && res.statusCode < 300 ? null : new Error('HTTP ' + res.statusCode),
        { status: res.statusCode, body: parsed });
    });
  });
  req.on('error', function (e) { cb(e, null); });
  req.setTimeout(8000, function () { req.abort(); });
  req.end();
}

/* ---------- Local HTTP API for the launcher page ---------- */

function reply(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(obj));
}

function asResult(res, label) {
  return function (err, result) {
    if (err) {
      log(label + ' failed: ' + err.message);
      reply(res, 200, { ok: false, error: err.message, result: result || null });
    } else {
      log(label + ' ok');
      reply(res, 200, { ok: true, result: result });
    }
  };
}

var SAFE_KEY = /^KEY_[A-Z0-9_]{1,30}$/;
var SAFE_ID = /^[A-Za-z0-9._-]{1,80}$/;

var server = http.createServer(function (req, res) {
  var u = urlLib.parse(req.url, true);
  var q = u.query || {};
  var port = q.port === String(TV_PLAIN_PORT) ? TV_PLAIN_PORT : TV_SECURE_PORT;
  log(req.method + ' ' + req.url);
  try {
    switch (u.pathname) {
      case '/ping':
        return reply(res, 200, { ok: true, result: { node: process.version, startedAt: startedAt, hasToken: !!readToken() } });
      case '/log':
        return reply(res, 200, { ok: true, result: logLines });
      case '/info':
        return tvRest('GET', '/api/v2/', asResult(res, 'info'));
      case '/key':
        if (!SAFE_KEY.test(q.k || '')) return reply(res, 400, { ok: false, error: 'Invalid key name' });
        return sendKey(port, q.k, asResult(res, 'key ' + q.k + ' on ' + port));
      case '/apps':
        return getApps(port, asResult(res, 'app list on ' + port));
      case '/launch-ws':
        if (!SAFE_ID.test(q.id || '')) return reply(res, 400, { ok: false, error: 'Invalid app id' });
        return launchViaSocket(port, q.id, q.type === 'NATIVE_LAUNCH' ? 'NATIVE_LAUNCH' : 'DEEP_LINK',
          asResult(res, 'ws launch ' + q.id));
      case '/launch-rest':
        if (!SAFE_ID.test(q.id || '')) return reply(res, 400, { ok: false, error: 'Invalid app id' });
        return tvRest('POST', '/api/v2/applications/' + encodeURIComponent(q.id), asResult(res, 'rest launch ' + q.id));
      case '/forget-token':
        forgetToken();
        return reply(res, 200, { ok: true, result: 'token removed' });
      default:
        return reply(res, 404, { ok: false, error: 'Unknown endpoint' });
    }
  } catch (e) {
    log('Handler error: ' + e.message);
    return reply(res, 500, { ok: false, error: e.message });
  }
});

server.on('error', function (e) { log('HTTP server error: ' + e.message); });
server.listen(SERVICE_PORT, '127.0.0.1', function () {
  log('TV Launcher service listening on 127.0.0.1:' + SERVICE_PORT + ' (node ' + process.version + ')');
});
