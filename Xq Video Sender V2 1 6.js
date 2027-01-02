/* ============================================================================
 * @name 发视频（画面+声音 · 流式直传与通用双路线）
 * @version 2.1.6
 * @author 夏青Phone 扩展
 * @description 零后端即装即用：支持 Gemini Files API 二进制流式直传（告别 base64 爆内存与体积限制，支持大视频直传）+ 协议自动探测与同轮无感降级（遇仅 OpenAI 格式反代自动切至抽帧+音轨/STT）+ <视频摘要> 自动持久化（AI 跨轮永久记得视频内容且进总结）+ 弹窗按需创建并即刻释放 ObjectURL 的严格内存生命周期管理。
 * ============================================================================ */
(function () {
  'use strict';

  var EXT_VER = '2.1.6';
  var CFG_KEY = 'xq_video_cfg_v2';
  var PROTO_CACHE_KEY = 'xq_video_proto_cache_v1';
  var STYLE_ID = 'xqvid-style';
  var MAX_FILE_HANDLES = 5;

  var DEFAULT_CFG = {
    enabled: true,
    useGeminiNative: true,  // 开：优先走 Gemini 原生（Files API 流式直传，含兼容原生端点的反代）；关：直接走抽帧+音轨
    rememberSummary: true,  // 让 AI 在回复最开头写隐藏 <视频摘要> 并存入聊天记录，后续轮次与总结均保留记忆
    frameCount: 6,          // 抽帧数量（3 ~ 12）
    frameMaxWidth: 768,
    frameQuality: 0.72,
    audioPolicy: 'audio',   // 'audio' | 'stt' | 'none'
    inlineThresholdMB: 4,   // ≤ 此体积用 inlineData 免一次上传往返；> 此体积强制走 Files API 二进制流式上传
    maxInlineFallbackMB: 12,// 若反代未暴露 /upload/v1beta/files 时，inlineData 兜底安全上限
    maxAudioSec: 90,        // 浏览器兜底模式下音轨截取上限（秒）
    useTermuxBackend: true, // 优先调用 Termux 8787 /video-process（ffmpeg 抽帧 + 32kbps MP3 压缩音轨）
    termuxUrl: 'http://127.0.0.1:8787',
    showDiag: false,        // 排查用：默认关闭，需要时可在设置里打开
    showToast: true
  };

  /* 仅存内存：待发载荷与按需预览句柄（绝不把原视频写入 IndexedDB / 备份包） */
  var pendingByMsgId = {};  // msgId -> { cid, file, mime, durSec, sizeMB, name, mode, fileUri?, dataB64?, frames?, audioWavB64?, transcript? }
  var fileHandleOrder = []; // LRU 最多保留 MAX_FILE_HANDLES 个 OS File 句柄（零内存拷贝，仅点播放时 createObjectURL）
  var fileHandleByMsgId = {}; // msgId -> File
  var lastPlusInjected = false;

  function loadJson(key, fallback) {
    try {
      if (window.XQExt && XQExt.store && XQExt.store.get) {
        var v = XQExt.store.get(key, null);
        if (v && typeof v === 'object') return v;
      }
      var raw = JSON.parse(localStorage.getItem(key) || 'null');
      return (raw && typeof raw === 'object') ? raw : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJson(key, obj) {
    try {
      if (window.XQExt && XQExt.store && XQExt.store.set) {
        XQExt.store.set(key, obj);
      } else {
        localStorage.setItem(key, JSON.stringify(obj));
      }
    } catch (_) {}
  }

  function loadCfg() {
    var base = Object.assign({}, DEFAULT_CFG, loadJson(CFG_KEY, {}));
    base.frameCount = Math.min(12, Math.max(3, Number(base.frameCount) || 6));
    base.inlineThresholdMB = Math.min(10, Math.max(1, Number(base.inlineThresholdMB) || 4));
    base.maxInlineFallbackMB = Math.min(18, Math.max(4, Number(base.maxInlineFallbackMB) || 12));
    base.maxAudioSec = Math.min(180, Math.max(15, Number(base.maxAudioSec) || 90));
    return base;
  }

  var cfg = loadCfg();
  var protoCache = loadJson(PROTO_CACHE_KEY, {}); // { [normalizedRoot]: { filesApi: bool|null, geminiNative: bool|null, ts } }

  function saveCfg() { saveJson(CFG_KEY, cfg); }
  function saveProtoCache() { saveJson(PROTO_CACHE_KEY, protoCache); }

  function notify(msg) {
    if (!cfg.showToast) return;
    if (typeof window.toast === 'function') window.toast(msg);
  }

  function fmtDur(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  function geminiRoot(base) {
    return String(base || '').trim().replace(/\/+$/, '').replace(/\/v1(beta)?(\/models)?$/i, '');
  }

  function getProtoState(base) {
    var root = geminiRoot(base);
    if (!root) return { geminiNative: null, filesApi: null };
    var entry = protoCache[root];
    // 缓存有效期 7 天
    if (entry && entry.ts && (Date.now() - entry.ts < 7 * 86400000)) return entry;
    return { geminiNative: null, filesApi: null, ts: 0 };
  }

  function setProtoState(base, patch) {
    var root = geminiRoot(base);
    if (!root) return;
    var cur = Object.assign({ geminiNative: null, filesApi: null }, getProtoState(base), patch, { ts: Date.now() });
    protoCache[root] = cur;
    saveProtoCache();
  }

  function isOfficialGemini(base) {
    if (typeof window.isGemini === 'function') return !!window.isGemini(base);
    return /generativelanguage\.googleapis\.com/i.test(String(base || ''));
  }

  /* -------------------- 严格内存生命周期管理 -------------------- */
  function trackFileHandle(msgId, file) {
    if (!msgId || !file) return;
    fileHandleByMsgId[msgId] = file;
    var idx = fileHandleOrder.indexOf(msgId);
    if (idx >= 0) fileHandleOrder.splice(idx, 1);
    fileHandleOrder.push(msgId);
    while (fileHandleOrder.length > MAX_FILE_HANDLES) {
      var oldest = fileHandleOrder.shift();
      delete fileHandleByMsgId[oldest];
    }
  }

  function releaseMsgPayload(msgId) {
    if (!msgId) return;
    delete pendingByMsgId[msgId];
  }

  function releaseAllPending() {
    Object.keys(pendingByMsgId).forEach(function (id) { delete pendingByMsgId[id]; });
  }

  function releaseAllMemory() {
    releaseAllPending();
    fileHandleOrder = [];
    Object.keys(fileHandleByMsgId).forEach(function (id) { delete fileHandleByMsgId[id]; });
  }

  window.addEventListener('pagehide', releaseAllMemory);

  /* -------------------- 样式注入 -------------------- */
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = [
      '.xqvid-card{position:relative;width:210px;max-width:62vw;border-radius:14px;overflow:hidden;background:#111;color:#fff;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,0.12);}',
      '.xqvid-card img{display:block;width:100%;height:auto;max-height:240px;object-fit:cover;background:#1d1d1f;}',
      '.xqvid-play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:44px;height:44px;border-radius:50%;background:rgba(0,0,0,0.52);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;}',
      '.xqvid-play svg{width:20px;height:20px;fill:#fff;margin-left:2px;}',
      '.xqvid-bar{position:absolute;left:0;right:0;bottom:0;padding:18px 9px 7px;background:linear-gradient(transparent,rgba(0,0,0,0.72));display:flex;align-items:center;justify-content:space-between;font-size:11.5px;line-height:1.2;}',
      '.xqvid-badge{background:rgba(255,255,255,0.22);padding:2px 6px;border-radius:999px;font-size:10.5px;}',
      '.xqvid-modal{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.92);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;}',
      '.xqvid-modal video{max-width:100%;max-height:82vh;border-radius:12px;background:#000;}',
      '.xqvid-modal-x{position:absolute;top:16px;right:16px;width:36px;height:36px;border-radius:50%;border:0;background:rgba(255,255,255,0.2);color:#fff;font-size:20px;cursor:pointer;}',
      '.xqvid-set-row{display:flex;flex-direction:column;gap:5px;margin-bottom:12px;}',
      '.xqvid-set-row label{font-size:13px;font-weight:600;}',
      '.xqvid-set-row select,.xqvid-set-row input[type=number]{width:100%;padding:8px 10px;border:1px solid var(--line,#ddd);border-radius:10px;background:transparent;color:inherit;font-size:13.5px;}',
      '.xqvid-set-chk{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;font-size:13.5px;}',
      '.xqvid-tip{font-size:12px;line-height:1.55;color:var(--sub,#666);background:rgba(128,128,128,0.08);padding:9px 11px;border-radius:10px;margin-top:8px;}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* -------------------- 媒体工具：按需预览 / 抽帧 / 音轨 -------------------- */
  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var res = String(fr.result || '');
        var idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      fr.onerror = function () { reject(fr.error || new Error('读取视频失败')); };
      fr.readAsDataURL(file);
    });
  }

  function extractFramesFromFile(file, count, maxW, quality) {
    return new Promise(function (resolve, reject) {
      var tempUrl = URL.createObjectURL(file);
      var v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.src = tempUrl;

      var cleanup = function () {
        try { v.removeAttribute('src'); v.load(); } catch (_) {}
        try { URL.revokeObjectURL(tempUrl); } catch (_) {}
      };

      var timer = setTimeout(function () {
        cleanup();
        reject(new Error('视频解码超时，请换一个更短或 MP4 格式的视频'));
      }, 25000);

      v.onerror = function () {
        clearTimeout(timer);
        cleanup();
        reject(new Error('浏览器无法解码该视频格式'));
      };

      v.onloadedmetadata = async function () {
        try {
          var dur = Number(v.duration) || 0;
          var vw = v.videoWidth || 640;
          var vh = v.videoHeight || 360;
          var scale = Math.min(1, maxW / Math.max(vw, vh));
          var cw = Math.max(120, Math.round(vw * scale));
          var ch = Math.max(120, Math.round(vh * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d');

          var seekTo = function (t) {
            return new Promise(function (res) {
              var done = false;
              var finish = function () { if (!done) { done = true; res(); } };
              var to = setTimeout(finish, 2500);
              v.onseeked = function () { clearTimeout(to); finish(); };
              try { v.currentTime = Math.max(0, Math.min(dur > 0.2 ? dur - 0.1 : 0, t)); }
              catch (_) { clearTimeout(to); finish(); }
            });
          };

          var frames = [];
          var thumb = '';
          var n = Math.max(1, count);
          for (var i = 0; i < n; i++) {
            var frac = n === 1 ? 0.1 : (i + 0.5) / n;
            var t = dur > 0.3 ? dur * frac : 0;
            await seekTo(t);
            ctx.drawImage(v, 0, 0, cw, ch);
            var url = canvas.toDataURL('image/jpeg', quality);
            frames.push(url);
            if (i === 0) thumb = url;
          }
          clearTimeout(timer);
          cleanup();
          resolve({ durSec: dur, width: vw, height: vh, thumb: thumb, frames: frames });
        } catch (err) {
          clearTimeout(timer);
          cleanup();
          reject(err);
        }
      };
    });
  }

  function floatToWavB64(samples, sampleRate) {
    var len = samples.length;
    var buf = new ArrayBuffer(44 + len * 2);
    var view = new DataView(buf);
    function writeStr(o, str) { for (var k = 0; k < str.length; k++) view.setUint8(o + k, str.charCodeAt(k)); }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + len * 2, true);
    writeStr(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, len * 2, true);
    for (var j = 0; j < len; j++) {
      var s = Math.max(-1, Math.min(1, samples[j]));
      view.setInt16(44 + j * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    var bytes = new Uint8Array(buf);
    var out = '';
    for (var i = 0; i < bytes.length; i += 8192) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(out);
  }

  async function extractAudioWavB64(file, maxSec) {
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    var OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AudioCtx || !OfflineCtx) return '';
    var arr = await file.arrayBuffer();
    var actx = new AudioCtx();
    var decoded = null;
    try { decoded = await actx.decodeAudioData(arr); }
    catch (_) { try { actx.close(); } catch (__) {} return ''; }
    try { actx.close(); } catch (_) {}
    if (!decoded || !decoded.duration || decoded.duration < 0.15) return '';

    var clipSec = Math.min(decoded.duration, maxSec);
    var rate = 16000;
    var oc = new OfflineCtx(1, Math.max(1, Math.ceil(clipSec * rate)), rate);
    var src = oc.createBufferSource();
    src.buffer = decoded;
    src.connect(oc.destination);
    src.start(0, 0, clipSec);
    var rendered = await oc.startRendering();
    return floatToWavB64(rendered.getChannelData(0), rate);
  }

  async function processViaTermux(file) {
    if (!cfg.useTermuxBackend || !cfg.termuxUrl) return null;
    var base = String(cfg.termuxUrl).trim().replace(/\/+$/, '');
    var wantAudio = cfg.audioPolicy === 'none' ? '0' : '1';
    var url = base + '/video-process?frames=' + encodeURIComponent(cfg.frameCount)
      + '&maxWidth=' + encodeURIComponent(cfg.frameMaxWidth)
      + '&audio=' + wantAudio
      + '&maxAudioSec=' + encodeURIComponent(Math.max(cfg.maxAudioSec, 180))
      + '&audioBitrate=32k';
    var ctrl = new AbortController();
    var to = setTimeout(function () { ctrl.abort(); }, 45000);
    try {
      var resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'video/mp4' },
        body: file,
        signal: ctrl.signal
      });
      if (!resp.ok) return null;
      var data = await resp.json().catch(function () { return null; });
      if (!data || !data.ok || (!Array.isArray(data.frames) && !data.audioB64)) return null;
      return data;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(to);
    }
  }

  async function prepareFramesAudioPayload(p) {
    if (p.frames && p.frames.length) return p;
    // 优先走 Termux 8787 ffmpeg 后端（流式上传 + 32kbps MP3 压缩音轨，比 WAV 小约 8 倍）
    if (cfg.useTermuxBackend) {
      notify('正在通过 Termux ffmpeg 抽帧并压缩音轨…');
      var tr = await processViaTermux(p.file);
      if (tr) {
        p.frames = Array.isArray(tr.frames) ? tr.frames : [];
        p.durSec = Number(tr.durSec) || p.durSec;
        p.mode = (cfg.audioPolicy === 'none') ? 'frames_only' : 'frames_audio';
        p.audioMime = tr.audioMime || 'audio/mp3';
        if (p.mode === 'frames_audio' && tr.audioB64) {
          if (cfg.audioPolicy === 'stt' && typeof window.sttReady === 'function' && window.sttReady() && typeof window.sttTranscribe === 'function') {
            try {
              var sttTxt0 = String(await window.sttTranscribe('data:' + p.audioMime + ';base64,' + tr.audioB64) || '').trim();
              if (sttTxt0) p.transcript = sttTxt0;
              else p.audioWavB64 = tr.audioB64;
            } catch (_) {
              p.audioWavB64 = tr.audioB64;
            }
          } else {
            p.audioWavB64 = tr.audioB64;
          }
        }
        return p;
      }
      notify('未连上 Termux，已自动改用浏览器本地抽帧');
    }
    notify('正在本地抽帧提取画面…');
    var info = await extractFramesFromFile(p.file, cfg.frameCount, cfg.frameMaxWidth, cfg.frameQuality);
    p.frames = info.frames;
    p.durSec = info.durSec || p.durSec;
    p.mode = (cfg.audioPolicy === 'none') ? 'frames_only' : 'frames_audio';
    if (p.mode === 'frames_audio') {
      notify('正在提取音轨…');
      var wav = await extractAudioWavB64(p.file, cfg.maxAudioSec);
      if (wav) {
        if (cfg.audioPolicy === 'stt' && typeof window.sttReady === 'function' && window.sttReady() && typeof window.sttTranscribe === 'function') {
          try {
            var sttTxt = String(await window.sttTranscribe('data:audio/wav;base64,' + wav) || '').trim();
            if (sttTxt) p.transcript = sttTxt;
            else p.audioWavB64 = wav;
          } catch (_) {
            p.audioWavB64 = wav;
          }
        } else {
          p.audioWavB64 = wav;
        }
      }
    }
    return p;
  }

  /* -------------------- Gemini Files API 二进制流式上传（零 base64 膨胀） -------------------- */
  async function uploadToGeminiFilesApi(base, key, file, signal) {
    var root = geminiRoot(base);
    var mime = file.type || 'video/mp4';
    var startUrl = root + '/upload/v1beta/files?key=' + encodeURIComponent(key || '');

    var startResp = await fetch(startUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(file.size),
        'X-Goog-Upload-Header-Content-Type': mime
      },
      body: JSON.stringify({ file: { display_name: file.name || ('video_' + Date.now() + '.mp4') } }),
      signal: signal
    });

    if (startResp.status === 404 || startResp.status === 405 || startResp.status === 501) {
      var nf = new Error('NO_FILES_API');
      nf.status = startResp.status;
      throw nf;
    }
    if (!startResp.ok) {
      var t0 = await startResp.text().catch(function () { return ''; });
      throw new Error('Files API 初始化失败 HTTP ' + startResp.status + (t0 ? '：' + t0.slice(0, 80) : ''));
    }

    var uploadUrl = startResp.headers.get('x-goog-upload-url') || startResp.headers.get('X-Goog-Upload-URL');
    if (!uploadUrl) {
      var nu = new Error('NO_FILES_API');
      nu.status = 404;
      throw nu;
    }

    notify('正在流式上传视频（' + (file.size / 1048576).toFixed(1) + 'MB）…');
    var upResp = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'Content-Length': String(file.size),
        'X-Goog-Upload-Offset': '0',
        'X-Goog-Upload-Command': 'upload, finalize'
      },
      body: file, // 直接发送原始二进制 File，零 base64 膨胀！
      signal: signal
    });
    if (!upResp.ok) {
      throw new Error('视频上传失败 HTTP ' + upResp.status);
    }
    var meta = await upResp.json().catch(function () { return null; });
    var fileObj = (meta && meta.file) || meta;
    if (!fileObj || !fileObj.uri) {
      throw new Error('上传成功但未返回 file_uri');
    }

    // 若服务端还在处理视频帧/音轨，轮询等待变为 ACTIVE
    var name = fileObj.name;
    var state = fileObj.state || 'ACTIVE';
    var polls = 0;
    while (state === 'PROCESSING' && name && polls < 40) {
      notify('正在等待服务器处理视频…');
      await new Promise(function (r) { setTimeout(r, 1500); });
      polls++;
      var pollResp = await fetch(root + '/v1beta/' + name + '?key=' + encodeURIComponent(key || ''), { signal: signal });
      if (!pollResp.ok) break;
      var pollData = await pollResp.json().catch(function () { return null; });
      if (pollData) {
        state = pollData.state || state;
        if (pollData.uri) fileObj.uri = pollData.uri;
      }
      if (state === 'FAILED') throw new Error('服务器处理视频失败');
    }
    return { uri: fileObj.uri, mimeType: fileObj.mimeType || mime };
  }

  /* -------------------- 摘要提取与持久化 -------------------- */
  function extractVideoSummary(rawText) {
    var s = String(rawText || '');
    var summaries = [];
    var cleaned = s.replace(/<\s*视频摘要\s*>([\s\S]*?)<\/\s*视频摘要\s*>/gi, function (_, inner) {
      var t = String(inner || '').replace(/\s+/g, ' ').trim();
      if (t) summaries.push(t);
      return '';
    }).replace(/^\n+/, '').trim();
    return { summary: summaries.join('；'), text: cleaned };
  }

  async function saveVideoSummaryToMsg(msgId, summary) {
    if (!msgId || !summary || typeof window.dbGet !== 'function' || typeof window.dbPut !== 'function') return;
    try {
      var rec = await window.dbGet('messages', msgId);
      if (!rec) return;
      rec.meta = rec.meta || {};
      rec.meta.xqVideo = rec.meta.xqVideo || {};
      rec.meta.xqVideo.summary = summary;
      var durTxt = rec.meta.xqVideo.durTxt || '00:00';
      var modeLabel = rec.meta.xqVideo.modeLabel || '视频';
      rec.content = '[视频 ' + durTxt + ' · ' + modeLabel + ']（内容摘要：' + summary + '）';
      await window.dbPut('messages', rec);
    } catch (_) {}
  }

  async function updateMsgModeLabel(msgId, newLabel) {
    if (!msgId || !newLabel || typeof window.dbGet !== 'function' || typeof window.dbPut !== 'function') return;
    try {
      var rec = await window.dbGet('messages', msgId);
      if (!rec || !rec.meta || !rec.meta.xqVideo) return;
      rec.meta.xqVideo.modeLabel = newLabel;
      var sumPart = rec.meta.xqVideo.summary ? ('（内容摘要：' + rec.meta.xqVideo.summary + '）') : '';
      rec.content = '[视频 ' + (rec.meta.xqVideo.durTxt || '00:00') + ' · ' + newLabel + ']' + sumPart;
      await window.dbPut('messages', rec);
      var row = document.querySelector('.row[data-id="' + msgId + '"] .xqvid-badge');
      if (row) row.textContent = newLabel;
    } catch (_) {}
  }

  /* -------------------- 按需创建、关弹窗即销毁的预览 -------------------- */
  function openPreview(msgId) {
    var file = fileHandleByMsgId[msgId];
    if (!file) {
      notify('原视频未存入数据库以防卡顿（当前仅保留封面和内容摘要）');
      return;
    }
    var objUrl = URL.createObjectURL(file);
    var wrap = document.createElement('div');
    wrap.className = 'xqvid-modal';
    wrap.innerHTML = '<button type="button" class="xqvid-modal-x" aria-label="关闭">×</button><video controls autoplay playsinline src="' + objUrl + '"></video>';
    var closeModal = function () {
      var v = wrap.querySelector('video');
      if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {} }
      try { URL.revokeObjectURL(objUrl); } catch (_) {}
      wrap.remove();
    };
    wrap.onclick = function (e) { if (e.target === wrap) closeModal(); };
    wrap.querySelector('.xqvid-modal-x').onclick = closeModal;
    document.body.appendChild(wrap);
  }

  function enhanceVideoBubble(row) {
    if (!row || row.__xqvidStyled) return;
    var id = row.getAttribute('data-id');
    var bub = row.querySelector('.bubble');
    if (!id || !bub) return;
    var raw = String(bub.textContent || '');
    var m = raw.match(/\[视频\s*(\d{2}:\d{2})(?:\s*·\s*([^\]\n]+))?\]/);
    if (!m) return;

    row.__xqvidStyled = true;
    var durTxt = m[1] || '00:00';
    var badgeTxt = m[2] ? m[2].trim() : '视频';

    if (typeof window.dbGet === 'function') {
      window.dbGet('messages', id).then(function (rec) {
        if (!rec || !rec.meta || !rec.meta.xqVideo) return;
        var v = rec.meta.xqVideo;
        var thumb = v.thumb || '';
        bub.style.padding = '0';
        bub.style.background = 'transparent';
        bub.style.boxShadow = 'none';
        bub.innerHTML = [
          '<div class="xqvid-card">',
          (thumb ? '<img src="' + thumb + '" alt="视频封面">' : '<div style="height:120px;background:#1c1c1e;"></div>'),
          '  <div class="xqvid-play"><svg viewBox="0 0 24 24"><polygon points="7 4 20 12 7 20 7 4"/></svg></div>',
          '  <div class="xqvid-bar"><span>' + durTxt + '</span><span class="xqvid-badge">' + (v.modeLabel || badgeTxt) + '</span></div>',
          '</div>'
        ].join('');
        var card = bub.querySelector('.xqvid-card');
        if (card) card.onclick = function () { openPreview(id); };
      }).catch(function () {});
    }
  }

  function observeChatBubbles() {
    var box = document.getElementById('msgs');
    if (!box || box.__xqvidObserved) return;
    box.__xqvidObserved = true;
    box.querySelectorAll('.row[data-id]').forEach(enhanceVideoBubble);
    var mo = new MutationObserver(function (muts) {
      muts.forEach(function (mu) {
        mu.addedNodes.forEach(function (n) {
          if (n && n.nodeType === 1 && n.classList.contains('row')) enhanceVideoBubble(n);
        });
        // 注意：退出聊天或切换会话时宿主会清空 #msgs DOM，绝不能在 removedNodes 里删除句柄！
        // fileHandleByMsgId 已有 LRU 5 条上限且仅保存轻量 File 引用，离开页面时由 pagehide 统一清理。
      });
    });
    mo.observe(box, { childList: true });
  }

  /* -------------------- 选择视频（秒选，真正发送时再按协议流式上传或降级） -------------------- */
  function openVideoPicker() {
    if (!cfg.enabled) { notify('发视频扩展已关闭'); return; }
    var ch = window.cur;
    if (!ch || !ch.id) { notify('请先进入一个聊天对话'); return; }

    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'video/*';
    inp.onchange = async function () {
      var file = inp.files && inp.files[0];
      if (!file) return;
      var sizeMB = file.size / (1024 * 1024);
      notify('正在生成视频封面…');

      try {
        // 先只抽 1 张轻封面，毫秒级上屏，不浪费内存！
        var cover = await extractFramesFromFile(file, 1, 512, 0.72);
        var durTxt = fmtDur(cover.durSec);
        var s = window.settings || {};
        var pState = getProtoState(s.baseUrl);
        var willTryGem = cfg.useGeminiNative && pState.geminiNative !== false;
        var modeLabel = willTryGem
          ? (sizeMB > cfg.inlineThresholdMB ? '流式待传' : '原生待发')
          : '抽帧待发';

        var msgId = typeof window.uid === 'function' ? window.uid('m') : ('m_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
        var msgObj = {
          id: msgId,
          characterId: ch.id,
          role: 'user',
          type: 'text',
          content: '[视频 ' + durTxt + ' · ' + modeLabel + ']',
          ts: Date.now(),
          meta: {
            xqVideo: {
              durSec: cover.durSec,
              durTxt: durTxt,
              mode: willTryGem ? 'gemini' : 'frames_audio',
              modeLabel: modeLabel,
              thumb: cover.thumb,
              name: file.name || 'video.mp4'
            }
          }
        };

        if (typeof window.dbPut === 'function') await window.dbPut('messages', msgObj);

        pendingByMsgId[msgId] = {
          cid: ch.id,
          file: file,
          mime: file.type || 'video/mp4',
          durSec: cover.durSec,
          sizeMB: sizeMB,
          name: file.name || 'video.mp4',
          mode: willTryGem ? 'gemini' : 'frames_audio',
          fileUri: '',
          dataB64: '',
          frames: [],
          audioWavB64: '',
          transcript: ''
        };
        trackFileHandle(msgId, file);

        var box = document.getElementById('msgs');
        if (box && typeof window.msgNode === 'function') {
          var node = window.msgNode(msgObj);
          if (node) {
            box.appendChild(node);
            enhanceVideoBubble(node);
            box.scrollTop = box.scrollHeight;
          }
        }
        notify('视频已就绪（' + sizeMB.toFixed(1) + 'MB），点「等回复」发送');
      } catch (err) {
        notify('视频读取失败：' + (err && err.message ? err.message : err));
      }
    };
    inp.click();
  }

  /* -------------------- 挂钩 PLUS_ITEMS -------------------- */
  function injectPlusButton() {
    if (!Array.isArray(window.PLUS_ITEMS)) return false;
    var exists = window.PLUS_ITEMS.some(function (it) { return it && it[0] === '视频'; });
    if (exists) { lastPlusInjected = true; return true; }
    var item = [
      '视频',
      'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM16 10l5-3v10l-5-3v-4z',
      function () { openVideoPicker(); }
    ];
    var imgIdx = window.PLUS_ITEMS.findIndex(function (it) { return it && it[0] === '图片'; });
    if (imgIdx >= 0) window.PLUS_ITEMS.splice(imgIdx + 1, 0, item);
    else window.PLUS_ITEMS.push(item);
    lastPlusInjected = true;
    return true;
  }

  /* -------------------- 构造多模态 parts -------------------- */
  function buildSummaryHint() {
    return cfg.rememberSummary
      ? ' 请在你回复的最最开头先写一对 <视频摘要>50~150字客观概括画面内容、关键文字/动作以及声音/台词/情绪或背景音乐</视频摘要> 标签（用户看不到，方便你后续轮次和自动总结一直记得这个视频），然后再正常回复。'
      : '';
  }

  function buildGeminiVideoParts(p) {
    var header = '[用户发来一段视频，时长 ' + fmtDur(p.durSec) + '，大小约 ' + p.sizeMB.toFixed(1) + 'MB]（请同时观看画面并听里面的声音/对话/背景音乐后自然回应）' + buildSummaryHint();
    if (p.fileUri) {
      return [
        { type: 'text', text: header },
        { type: 'xq_video_file', mime: p.mime || 'video/mp4', uri: p.fileUri }
      ];
    }
    return [
      { type: 'text', text: header },
      { type: 'xq_video_inline', mime: p.mime || 'video/mp4', data: p.dataB64 }
    ];
  }

  function buildFramesParts(p) {
    var parts = [];
    var header = '[用户发来一段视频，时长 ' + fmtDur(p.durSec) + '，大小约 ' + p.sizeMB.toFixed(1) + 'MB]';
    var desc = header + '（已抽取 ' + (p.frames ? p.frames.length : 0) + ' 张关键帧画面';
    if (p.audioWavB64) desc += ' + 原视频音轨，请结合画面和声音一起理解';
    else if (p.transcript) desc += '，音轨台词：「' + p.transcript + '」';
    desc += '）' + buildSummaryHint();
    parts.push({ type: 'text', text: desc });
    (p.frames || []).forEach(function (url) {
      parts.push({ type: 'image_url', image_url: { url: url } });
    });
    if (p.audioWavB64) parts.push({ type: 'audio_data', mime: p.audioMime || 'audio/wav', data: p.audioWavB64 });
    return parts;
  }

  function appendPartsToMessages(messages, extraParts) {
    var out = messages.slice();
    var lastIdx = -1;
    for (var i = out.length - 1; i >= 0; i--) {
      if (out[i] && out[i].role === 'user') { lastIdx = i; break; }
    }
    if (lastIdx >= 0) {
      var target = out[lastIdx];
      var curParts = typeof target.content === 'string'
        ? (target.content ? [{ type: 'text', text: target.content }] : [])
        : (Array.isArray(target.content) ? target.content.slice() : []);
      out[lastIdx] = Object.assign({}, target, { content: curParts.concat(extraParts) });
    } else {
      out.push({ role: 'user', content: extraParts });
    }
    return out;
  }

  async function sendGeminiNativeRequest(o, newMsgs) {
    var root = geminiRoot(o.base);
    var url = root + '/v1beta/models/' + encodeURIComponent(o.model) + ':generateContent?key=' + encodeURIComponent(o.key || '');
    var contents = newMsgs.map(function (m) {
      var parts = typeof m.content === 'string' ? [{ text: m.content }] : m.content.map(function (pt) {
        if (pt.type === 'xq_video_file') return { fileData: { mimeType: pt.mime, fileUri: pt.uri } };
        if (pt.type === 'xq_video_inline') return { inlineData: { mimeType: pt.mime, data: pt.data } };
        if (pt.type === 'image_url') {
          var mm = /^data:([^;]+);base64,([\s\S]*)$/.exec((pt.image_url && pt.image_url.url) || '');
          return mm ? { inlineData: { mimeType: mm[1], data: mm[2] } } : { text: '[图片]' };
        }
        if (pt.type === 'audio_data') return { inlineData: { mimeType: pt.mime, data: pt.data } };
        return { text: pt.text || '' };
      });
      return { role: m.role === 'assistant' ? 'model' : 'user', parts: parts };
    }).reduce(function (acc, c0) {
      var lst = acc[acc.length - 1];
      if (lst && lst.role === c0.role) lst.parts = lst.parts.concat(c0.parts);
      else acc.push(c0);
      return acc;
    }, []);
    if (!contents.length || contents[0].role !== 'user') contents.unshift({ role: 'user', parts: [{ text: '（开始）' }] });
    function isThoughtPart(pt) {
      if (!pt || typeof pt !== 'object') return false;
      if (pt.thought === true || pt.thought === 'true' || pt.thought === 1) return true;
      if (pt.type === 'thinking' || pt.type === 'thought' || pt.type === 'reasoning') return true;
      return false;
    }

    function stripLeakedGeminiThoughts(raw) {
      var t = String(raw || '');
      // 剥离显式思考标签
      t = t.replace(/<(think|thinking|thought|thoughts|reasoning)>[\s\S]*?<\/>/gi, '');
      t = t.replace(/<(think|thinking|thought|thoughts|reasoning)>[\s\S]*$/i, '');
      // 若反代剥掉了 thought:true，把思考摘要和正文混在同一个 text 里：
      // 只有当后面存在 <视频摘要> 或连续中文正文行时，才剥离开头纯英文规划段落，避免误删正常英文台词
      var tagMatch = /<\s*视频摘要\s*>/i.exec(t);
      if (tagMatch && tagMatch.index > 0) {
        var beforeTag = t.slice(0, tagMatch.index);
        if (/(?:I am |I'm |I need to |Evaluate |Analyze |Construct |Prioritize |Address |Respond to |Examine |Determine |Urge |Record )/i.test(beforeTag)) {
          t = t.slice(tagMatch.index);
        }
      }
      if (typeof window.stripThinking === 'function') {
        t = window.stripThinking(t);
      }
      return t.trim();
    }

    var body = {
      systemInstruction: { parts: [{ text: String(o.system || '') }] },
      contents: contents,
      generationConfig: {
        temperature: Number(o.temperature),
        thinkingConfig: { includeThoughts: false }
      }
    };
    if (Number(o.maxTokens) > 0) body.generationConfig.maxOutputTokens = Math.floor(Number(o.maxTokens));

    var resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: o.signal
    });
    if (resp.status === 404 || resp.status === 405) {
      var e404 = new Error('NO_GEMINI_NATIVE');
      e404.status = resp.status;
      throw e404;
    }
    var data = await resp.json().catch(function () { return null; });
    // 兼容不支持 thinkingConfig 的旧模型/反代：自动去掉该字段重试一次
    if (resp.status === 400 && data && data.error && /thinking/i.test(String(data.error.message || ''))) {
      delete body.generationConfig.thinkingConfig;
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: o.signal
      });
      data = await resp.json().catch(function () { return null; });
    }
    if (!resp.ok) {
      throw new Error((data && data.error && data.error.message) || ('HTTP ' + resp.status));
    }
    var cand = data && data.candidates && data.candidates[0];
    var parts = (cand && cand.content && Array.isArray(cand.content.parts)) ? cand.content.parts : [];
    var rawNonThought = parts
      .filter(function (pt) { return pt && !isThoughtPart(pt); })
      .map(function (pt) { return typeof pt.text === 'string' ? pt.text : ''; })
      .join('');
    var outText = stripLeakedGeminiThoughts(rawNonThought);
    var usageObj = (data && data.usageMetadata) ? {
      input: data.usageMetadata.promptTokenCount || 0,
      output: data.usageMetadata.candidatesTokenCount || 0,
      thoughts: data.usageMetadata.thoughtsTokenCount || 0,
      total: data.usageMetadata.totalTokenCount || 0
    } : null;
    if (o.onUsage && usageObj) o.onUsage(usageObj);
    var diag = {
      route: 'Gemini 原生 (' + (url.indexOf('generateContent') >= 0 ? 'generateContent' : 'other') + ')',
      model: o.model,
      base: o.base,
      httpStatus: resp.status,
      maxOutputTokens: body.generationConfig.maxOutputTokens || null,
      thinkingConfig: body.generationConfig.thinkingConfig ? JSON.stringify(body.generationConfig.thinkingConfig) : '未发送/不支持已移除',
      finishReason: (cand && cand.finishReason) || null,
      blockReason: (data && data.promptFeedback && data.promptFeedback.blockReason) || null,
      usage: usageObj,
      rawNonThoughtLen: rawNonThought.length,
      afterStripLen: outText.length,
      afterSummaryLen: null,
      parts: parts.slice(0, 12).map(function (pt) {
        var txt = (pt && typeof pt.text === 'string') ? pt.text : '';
        return {
          keys: pt && typeof pt === 'object' ? Object.keys(pt) : [],
          thought: pt ? pt.thought : undefined,
          type: pt ? pt.type : undefined,
          len: txt.length,
          preview: txt.replace(/\s+/g, ' ').slice(0, 120)
        };
      }),
      nonThoughtTail: outText.slice(-180)
    };
    window.__xqvidLastDiag = diag;
    return { __xqvidText: outText, __xqvidDiag: diag };
  }

  /* -------------------- 拦截 callLLMRaw：自动探测 + 无感降级 + 摘要写回 -------------------- */
  function installLlmHook() {
    if (typeof window.callLLMRaw !== 'function') return false;
    if (window.__xqvidHookVer === EXT_VER && window.__xqvidCallHooked) return true;
    // 热更新安全：始终复用最原始的 callLLMRaw，避免旧版钩子留在内存里继续生效
    if (!window.__xqvidOrigCallLLMRaw) {
      window.__xqvidOrigCallLLMRaw = window.callLLMRaw;
    }
    var origCallLLMRaw = window.__xqvidOrigCallLLMRaw;
    window.__xqvidCallHooked = true;
    window.__xqvidHookVer = EXT_VER;

    window.callLLMRaw = async function (o) {
      var ch = window.cur;
      var cid = ch && ch.id;
      var activeIds = cfg.enabled ? Object.keys(pendingByMsgId).filter(function (id) {
        return pendingByMsgId[id] && (!cid || pendingByMsgId[id].cid === cid);
      }) : [];

      if (!activeIds.length || !o || !Array.isArray(o.messages)) {
        return origCallLLMRaw.call(this, o);
      }

      var base = o.base || '';
      var pState = getProtoState(base);
      var tryGemini = cfg.useGeminiNative && (isOfficialGemini(base) || pState.geminiNative !== false);

      // 路线 1：优先 Gemini 原生（大视频走 Files API 流式直传，小视频 inlineData）
      if (tryGemini) {
        try {
          var gemParts = [];
          for (var gi = 0; gi < activeIds.length; gi++) {
            var id = activeIds[gi];
            var p = pendingByMsgId[id];
            if (!p.fileUri && !p.dataB64) {
              if (p.sizeMB <= cfg.inlineThresholdMB) {
                p.dataB64 = await readFileAsBase64(p.file);
                await updateMsgModeLabel(id, '原生直传');
              } else if (pState.filesApi !== false) {
                try {
                  var up = await uploadToGeminiFilesApi(base, o.key, p.file, o.signal);
                  p.fileUri = up.uri;
                  p.mime = up.mimeType || p.mime;
                  setProtoState(base, { filesApi: true, geminiNative: true });
                  await updateMsgModeLabel(id, '流式直传');
                } catch (upErr) {
                  if (upErr && upErr.message === 'NO_FILES_API') {
                    setProtoState(base, { filesApi: false });
                    if (p.sizeMB <= cfg.maxInlineFallbackMB) {
                      p.dataB64 = await readFileAsBase64(p.file);
                      await updateMsgModeLabel(id, '原生直传');
                    } else {
                      throw new Error('VIDEO_TOO_LARGE_FOR_INLINE');
                    }
                  } else {
                    throw upErr;
                  }
                }
              } else if (p.sizeMB <= cfg.maxInlineFallbackMB) {
                p.dataB64 = await readFileAsBase64(p.file);
                await updateMsgModeLabel(id, '原生直传');
              } else {
                throw new Error('VIDEO_TOO_LARGE_FOR_INLINE');
              }
            }
            buildGeminiVideoParts(p).forEach(function (pt) { gemParts.push(pt); });
          }

          var gemMsgs = appendPartsToMessages(o.messages, gemParts);
          var gemRes = await sendGeminiNativeRequest(o, gemMsgs);
          var gemReply = (gemRes && typeof gemRes === 'object' && typeof gemRes.__xqvidText === 'string') ? gemRes.__xqvidText : String(gemRes || '');
          var gemDiag = (gemRes && gemRes.__xqvidDiag) ? gemRes.__xqvidDiag : null;
          setProtoState(base, { geminiNative: true });

          if (cfg.rememberSummary && /<\s*视频摘要\s*>/i.test(gemReply)) {
            var ex1 = extractVideoSummary(gemReply);
            gemReply = ex1.text;
            if (ex1.summary) {
              activeIds.forEach(function (id2) { saveVideoSummaryToMsg(id2, ex1.summary); });
            }
          }
          if (gemDiag) {
            gemDiag.afterSummaryLen = gemReply.length;
            gemDiag.nonThoughtTail = gemReply.slice(-180);
            window.__xqvidLastDiag = gemDiag;
            if (cfg.showDiag) showDiagSheet(gemDiag);
          }
          // 发送成功后立刻释放待发视频载荷
          activeIds.forEach(releaseMsgPayload);
          return gemReply;
        } catch (err) {
          var isTooLargeInline = (err && err.message === 'VIDEO_TOO_LARGE_FOR_INLINE');
          var isProtoUnsupported = (err && (err.message === 'NO_GEMINI_NATIVE' || err.status === 404 || err.status === 405));
          if (!isTooLargeInline && !isProtoUnsupported) {
            throw err;
          }
          if (isTooLargeInline) {
            // 仅当前大视频超过内联上限且反代无 Files API：本轮走抽帧+音轨，绝不误伤 geminiNative 缓存！
            notify('视频较大且反代未开放 Files 上传，本条自动切换为抽帧+音轨');
          } else {
            // 反代确实不支持 Gemini 原生端点：记下探测结果并在本轮无感降级到抽帧+音轨！
            setProtoState(base, { geminiNative: false });
            notify('该反代仅支持通用格式，已自动切换为抽帧+音轨发送');
          }
        }
      }

      // 路线 2：OpenAI 通用格式（抽帧截图 + 原音轨 / STT 转台词）
      var oaParts = [];
      for (var oi = 0; oi < activeIds.length; oi++) {
        var oid = activeIds[oi];
        var op = pendingByMsgId[oid];
        await prepareFramesAudioPayload(op);
        var label = op.transcript
          ? (op.frames.length + '帧+字幕')
          : (op.audioWavB64 ? (op.frames.length + '帧+音轨') : (op.frames.length + '帧画面'));
        await updateMsgModeLabel(oid, label);
        buildFramesParts(op).forEach(function (pt) { oaParts.push(pt); });
      }
      var oaMsgs = appendPartsToMessages(o.messages, oaParts);
      var res = await origCallLLMRaw.call(this, Object.assign({}, o, { messages: oaMsgs }));
      var oaRawLen = typeof res === 'string' ? res.length : 0;
      if (typeof res === 'string' && cfg.rememberSummary && /<\s*视频摘要\s*>/i.test(res)) {
        var ex2 = extractVideoSummary(res);
        res = ex2.text;
        if (ex2.summary) {
          activeIds.forEach(function (id3) { saveVideoSummaryToMsg(id3, ex2.summary); });
        }
      }
      var oaDiag = {
        route: 'OpenAI 兼容（抽帧+音轨/字幕）',
        model: o.model,
        base: o.base,
        httpStatus: 200,
        maxOutputTokens: Number(o.maxTokens) > 0 ? Math.floor(Number(o.maxTokens)) : null,
        thinkingConfig: '不适用（走宿主 origCallLLMRaw）',
        finishReason: '由宿主处理',
        rawNonThoughtLen: oaRawLen,
        afterStripLen: oaRawLen,
        afterSummaryLen: typeof res === 'string' ? res.length : 0,
        parts: [{ keys: ['string'], thought: false, len: oaRawLen, preview: String(res || '').replace(/\s+/g, ' ').slice(0, 120) }],
        nonThoughtTail: String(res || '').slice(-180)
      };
      window.__xqvidLastDiag = oaDiag;
      if (cfg.showDiag) showDiagSheet(oaDiag);
      activeIds.forEach(releaseMsgPayload);
      return res;
    };
    return true;
  }

  /* -------------------- 请求/响应诊断弹窗（排查用） -------------------- */
  function safeUrlPreview(base) {
    return String(base || '').replace(/([?&]key=)[^&]+/gi, '$1***');
  }

  function showDiagSheet(diag) {
    if (!diag) { notify('暂无诊断记录，先发一次视频试试'); return; }
    window.__xqvidLastDiag = diag;
    var lines = [];
    lines.push('扩展版本: v' + EXT_VER);
    lines.push('路线: ' + (diag.route || '未知'));
    lines.push('模型: ' + (diag.model || '未知'));
    lines.push('接口: ' + safeUrlPreview(diag.base));
    lines.push('HTTP 状态: ' + (diag.httpStatus != null ? diag.httpStatus : '未知'));
    lines.push('maxOutputTokens: ' + (diag.maxOutputTokens || '未发送（默认）'));
    lines.push('thinkingConfig: ' + (diag.thinkingConfig || '未发送'));
    lines.push('finishReason: ' + (diag.finishReason || '无'));
    if (diag.blockReason) lines.push('blockReason: ' + diag.blockReason);
    if (diag.usage) {
      lines.push('Token: 输入=' + (diag.usage.input || 0)
        + ' | 思考=' + (diag.usage.thoughts || 0)
        + ' | 输出=' + (diag.usage.output || 0)
        + ' | 总计=' + (diag.usage.total || 0));
    }
    lines.push('清洗前后长度: 非thought拼接=' + (diag.rawNonThoughtLen != null ? diag.rawNonThoughtLen : '-')
      + ' -> 去思考后=' + (diag.afterStripLen != null ? diag.afterStripLen : '-')
      + ' -> 去摘要后=' + (diag.afterSummaryLen != null ? diag.afterSummaryLen : '-'));
    if (diag.error) lines.push('错误: ' + diag.error);
    lines.push('');
    lines.push('parts 结构 (' + ((diag.parts || []).length) + ' 项):');
    (diag.parts || []).forEach(function (pt, idx) {
      lines.push('#' + idx
        + ' keys=[' + pt.keys.join(',') + ']'
        + ' thought=' + String(pt.thought)
        + (pt.type ? (' type=' + pt.type) : '')
        + ' len=' + pt.len
        + (pt.preview ? ('\n  预览: ' + pt.preview) : ''));
    });
    if (diag.nonThoughtTail) {
      lines.push('');
      lines.push('最终文本末尾预览:');
      lines.push(diag.nonThoughtTail);
    }
    var fullTxt = lines.join('\n');

    var box = document.createElement('div');
    box.style.cssText = 'padding:14px 14px 10px;max-height:78vh;display:flex;flex-direction:column;';
    var h = document.createElement('h3');
    h.textContent = '发视频诊断报告 v' + EXT_VER;
    h.style.cssText = 'margin:0 0 8px;font-size:16px;';
    var pre = document.createElement('pre');
    pre.textContent = fullTxt;
    pre.style.cssText = 'margin:0;padding:10px;background:rgba(127,127,127,.1);border-radius:10px;font-size:11.5px;line-height:1.45;white-space:pre-wrap;word-break:break-all;overflow:auto;max-height:54vh;font-family:monospace;';
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;margin-top:10px;';
    var btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'btn primary';
    btnCopy.style.flex = '1';
    btnCopy.textContent = '复制诊断信息';
    btnCopy.onclick = function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullTxt).then(function () { notify('已复制诊断信息'); }, function () { notify('复制失败，可截图发送'); });
      } else {
        notify('当前环境不支持自动复制，直接截图发我就行');
      }
    };
    var btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'btn';
    btnClose.textContent = '关闭';
    btnClose.onclick = function () {
      if (typeof window.closeSheet === 'function') window.closeSheet();
    };
    row.appendChild(btnCopy);
    row.appendChild(btnClose);
    box.appendChild(h);
    box.appendChild(pre);
    box.appendChild(row);
    if (typeof window.openSheet === 'function') {
      setTimeout(function () { window.openSheet([box]); }, 120);
    }
  }

  /* -------------------- 扩展设置面板 -------------------- */
  function openSettingsSheet(api) {
    cfg = loadCfg();
    var box = document.createElement('div');
    var curBase = (window.settings && window.settings.baseUrl) || '';
    var pSt = getProtoState(curBase);
    var statusTxt = pSt.geminiNative === true
      ? ('已识别支持 Gemini 原生' + (pSt.filesApi === true ? ' + 流式上传' : ''))
      : (pSt.geminiNative === false ? '已识别仅支持通用格式（自动走抽帧+音轨）' : '尚未探测（下次发视频时自动识别）');

    box.innerHTML = [
      '<h3 style="margin:0 0 12px;">发视频设置 v' + EXT_VER + '</h3>',
      '<div class="xqvid-set-chk"><span>启用发视频按钮</span><input type="checkbox" id="xqv-on"' + (cfg.enabled ? ' checked' : '') + '></div>',
      '<div class="xqvid-set-chk"><span><b>优先 Gemini 原生流式直传</b></span><input type="checkbox" id="xqv-gem"' + (cfg.useGeminiNative ? ' checked' : '') + '></div>',
      '<div class="xqvid-set-chk"><span>让 AI 记住视频内容（隐藏摘要）</span><input type="checkbox" id="xqv-sum"' + (cfg.rememberSummary ? ' checked' : '') + '></div>',
      '<div class="xqvid-set-row"><label>抽帧数量（降级或关闭原生直传时用，3～12 张）</label><input type="number" id="xqv-frames" min="3" max="12" value="' + cfg.frameCount + '"></div>',
      '<div class="xqvid-set-row"><label>音轨策略（抽帧模式下）</label>',
      '  <select id="xqv-aud">',
      '    <option value="audio"' + (cfg.audioPolicy === 'audio' ? ' selected' : '') + '>直接发音频（模型能听笑声/BGM/语气）</option>',
      '    <option value="stt"' + (cfg.audioPolicy === 'stt' ? ' selected' : '') + '>优先用 STT 转台词文字</option>',
      '    <option value="none"' + (cfg.audioPolicy === 'none' ? ' selected' : '') + '>不发声音（仅发截图）</option>',
      '  </select>',
      '</div>',
      '<div class="xqvid-set-row"><label>走 Files API 流式上传的门槛（MB）</label><input type="number" id="xqv-th" min="1" max="10" value="' + cfg.inlineThresholdMB + '"></div>',
      '<div class="xqvid-set-chk"><span>优先调用 Termux 后端压缩（ffmpeg）</span><input type="checkbox" id="xqv-tr"' + (cfg.useTermuxBackend ? ' checked' : '') + '></div>',
      '<div class="xqvid-set-chk"><span>发视频后弹出诊断窗（排查用）</span><input type="checkbox" id="xqv-diag"' + (cfg.showDiag ? ' checked' : '') + '></div>',
      '<div class="xqvid-set-row"><label>Termux 后端地址</label><input type="text" id="xqv-tr-url" value="' + (cfg.termuxUrl || 'http://127.0.0.1:8787') + '" style="width:100%;padding:8px 10px;border:1px solid var(--line,#ddd);border-radius:10px;background:transparent;color:inherit;font-size:13.5px;"></div>',
      '<div class="xqvid-tip">💡 <b>当前接口状态：</b>' + statusTxt + '<br>• 大视频自动走 Gemini Files API 二进制流式上传（零 base64 膨胀）；<br>• 若反代返回 404/不支持，会自动记下并在本轮无感切到「抽帧+音轨」发送；<br>• 视频预览仅在你点开播放时创建，关弹窗立刻释放内存。</div>',
      '<div style="display:flex;gap:8px;margin-top:12px;">',
      '  <button type="button" class="btn" id="xqv-reset-proto" style="flex:1;font-size:12.5px;">重新探测接口</button>',
      '  <button type="button" class="btn" id="xqv-clear-mem" style="flex:1;font-size:12.5px;">释放待发内存</button>',
      '  <button type="button" class="btn" id="xqv-show-diag" style="flex:1;font-size:12.5px;">上次诊断</button>',
      '</div>',
      '<div style="display:flex;gap:10px;margin-top:10px;">',
      '  <button type="button" class="btn primary" id="xqv-save" style="flex:1;">保存设置</button>',
      '  <button type="button" class="btn" id="xqv-close">关闭</button>',
      '</div>'
    ].join('');

    box.querySelector('#xqv-reset-proto').onclick = function () {
      protoCache = {};
      saveProtoCache();
      notify('已清空接口探测缓存，下次发视频将重新识别');
    };
    box.querySelector('#xqv-show-diag').onclick = function () { showDiagSheet(window.__xqvidLastDiag); };
    box.querySelector('#xqv-clear-mem').onclick = function () {
      releaseAllMemory();
      notify('已释放全部待发视频与临时预览句柄');
    };
    box.querySelector('#xqv-save').onclick = function () {
      cfg.enabled = !!box.querySelector('#xqv-on').checked;
      cfg.useGeminiNative = !!box.querySelector('#xqv-gem').checked;
      cfg.rememberSummary = !!box.querySelector('#xqv-sum').checked;
      cfg.frameCount = Math.min(12, Math.max(3, Number(box.querySelector('#xqv-frames').value) || 6));
      cfg.audioPolicy = box.querySelector('#xqv-aud').value;
      cfg.inlineThresholdMB = Math.min(10, Math.max(1, Number(box.querySelector('#xqv-th').value) || 4));
      cfg.useTermuxBackend = !!box.querySelector('#xqv-tr').checked;
      cfg.showDiag = !!box.querySelector('#xqv-diag').checked;
      cfg.termuxUrl = String(box.querySelector('#xqv-tr-url').value || 'http://127.0.0.1:8787').trim();
      saveCfg();
      notify('发视频设置已保存');
      if (api && api.closeSheet) api.closeSheet();
    };
    box.querySelector('#xqv-close').onclick = function () {
      if (api && api.closeSheet) api.closeSheet();
    };

    if (api && api.openSheet) api.openSheet([box]);
  }

  /* -------------------- 启动与注册 -------------------- */
  function boot() {
    injectStyle();
    injectPlusButton();
    installLlmHook();
    observeChatBubbles();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  if (window.__xqvidBootTimer) clearInterval(window.__xqvidBootTimer);
  var retryCount = 0;
  window.__xqvidBootTimer = setInterval(function () {
    retryCount++;
    if (!lastPlusInjected) injectPlusButton();
    if (window.__xqvidHookVer !== EXT_VER) installLlmHook();
    observeChatBubbles();
    if ((lastPlusInjected && window.__xqvidHookVer === EXT_VER) || retryCount >= 30) {
      clearInterval(window.__xqvidBootTimer);
      window.__xqvidBootTimer = null;
    }
  }, 400);

  if (window.XQExt && typeof window.XQExt.register === 'function') {
    window.XQExt.register({
      name: '发视频（画面+声音 · 流式直传与通用双路线）',
      version: EXT_VER,
      onSettings: openSettingsSheet
    });
  } else {
    window.__xqVideoSenderSettings = openSettingsSheet;
  }
})();