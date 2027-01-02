/* ============================================================================
 * @name 国内链接全家桶直读
 * @version 1.6.3
 * @author 夏青Phone 扩展
 * @description 走手机 Termux 本地直读小红书、抖音、B站、微信公众号 + 免开 Termux 直读 X（Twitter）推文与原图，支持单轮最多 10 条连发链接依次解析、多链图片配额自定义（总图安全封顶 12 张防卡顿）、异步压缩、热门评论区抓取、AI分享卡片（含小红书/抖音/B站/公众号/微博/X/Instagram）内置悬浮窗与防 MCP 冲突
 * ============================================================================ */
(function () {
  'use strict';

  var EXT_VER = '1.6.3';

  var SCREEN_ID = 's-ext-cn-links';
  var STYLE_ID = 'xqcn-style';
  var CFG_KEY = 'cn_cfg_v1';
  var MEM_KEY_PREFIX = 'cn_mem_char_';
  var CARD_META_KEY = 'cn_card_meta_v1';
  var FAILED_URLS_KEY = 'cn_failed_urls_v1';
  var CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  var MAX_LINKS_PER_TURN = 10;
  var HARD_MAX_TOTAL_IMAGES = 12;

  var DEFAULT_CFG = {
    enabled: true,
    serverUrl: 'http://127.0.0.1:8787',
    enableXhs: true,
    enableDouyin: true,
    enableBilibili: true,
    enableWechat: true,
    enableX: true,
    enableShareCard: true,
    enableSelfShareCard: true,
    sendImagesToAI: true,
    enableVideoFrames: true,
    videoFrames: 6,
    maxImages: 4,
    multiLinkMediaMode: 'split', // 'split' | 'per4' | 'per6'
    fetchComments: true,
    maxComments: 10,
    catchupLookback: 8,
    rememberInChat: true,
    skipSummary: true,
    showToast: true
  };

  var PLATFORM_META = {
    xhs: {
      name: '小红书',
      color: '#ff2442',
      bg: '#fff1f3',
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>'
    },
    douyin: {
      name: '抖音',
      color: '#18181b',
      bg: '#f4f4f5',
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'
    },
    bilibili: {
      name: '哔哩哔哩',
      color: '#fb7299',
      bg: '#fff0f5',
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="13" rx="3"/><path d="M8 3l3 3M16 3l-3 3M9 11v2M15 11v2"/></svg>'
    },
    wechat: {
      name: '微信公众号',
      color: '#07c160',
      bg: '#ecfdf5',
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>'
    },
    weibo: {
      name: '微博',
      color: '#e6162d',
      bg: '#fff1f2',
      cardOnly: true,
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 18.5c-4.4 0-8-2.2-8-5 0-1.6 1.1-3.4 3-4.8 1.5-1.1 3.1-1.5 3.6-1 .4.4.1 1.2-.2 1.7 1.3-.5 3.2-.6 4.4.1.6.4.6 1.1.3 1.6 1.6.5 2.7 1.7 2.7 3 0 2.5-2.6 4.4-5.8 4.4z"/><path d="M15.5 6.5a4.5 4.5 0 0 1 4 4"/><path d="M16 3.5a7.5 7.5 0 0 1 6.5 7"/></svg>'
    },
    x: {
      name: 'X',
      color: '#0f172a',
      bg: '#f1f5f9',
      cardOnly: true,
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4l11.7 16H20L8.3 4H4z"/><path d="M20 4L4 20"/></svg>'
    },
    ins: {
      name: 'Instagram',
      color: '#e1306c',
      bg: '#fdf2f8',
      cardOnly: true,
      svg: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1"/></svg>'
    }
  };

  var state = {
    cfg: Object.assign({}, DEFAULT_CFG),
    cache: {},
    cardMeta: {},
    cardFetching: {},
    isScanningCards: false,
    lastUserScrollTs: 0,
    scrollListenerBound: false,
    rearmClickListener: null,
    scrollTouchListener: null,
    resolvingUrls: {},
    failedUrls: {},
    logs: [],
    api: null,
    store: null,
    active: false,
    observer: null,
    scanTimer: null
  };

  function toast(msg) {
    if (state.api && state.api.toast) state.api.toast(msg);
    else if (typeof window.toast === 'function') window.toast(msg);
  }

  function loadCfg() {
    try {
      var saved = state.store.get(CFG_KEY, null);
      if (saved && typeof saved === 'object') {
        state.cfg = Object.assign({}, DEFAULT_CFG, saved);
      }
    } catch (_) {}
    try {
      var cm = state.store.get(CARD_META_KEY, null);
      if (cm && typeof cm === 'object') state.cardMeta = cm;
    } catch (_) { state.cardMeta = {}; }
    try {
      var fu = state.store.get(FAILED_URLS_KEY, null);
      if (fu && typeof fu === 'object') {
        var nowTs = Date.now();
        var cleanedFu = {};
        Object.keys(fu).forEach(function (k) {
          if (fu[k] && (nowTs - Number(fu[k])) < 7 * 24 * 60 * 60 * 1000) cleanedFu[k] = Number(fu[k]);
        });
        state.failedUrls = cleanedFu;
      }
    } catch (_) { state.failedUrls = {}; }
  }

  function saveCfg() {
    try { state.store.set(CFG_KEY, state.cfg); } catch (_) {}
  }

  function saveFailedUrls() {
    try {
      var keys = Object.keys(state.failedUrls || {});
      if (keys.length > 80) {
        keys.sort(function (a, b) { return (state.failedUrls[a] || 0) - (state.failedUrls[b] || 0); });
        while (keys.length > 80) delete state.failedUrls[keys.shift()];
      }
      state.store.set(FAILED_URLS_KEY, state.failedUrls);
    } catch (_) {}
  }

  function markFailedUrl(u) {
    var k = normalizeUrl(u);
    if (!k) return;
    state.failedUrls[k] = Date.now();
    saveFailedUrls();
  }

  function clearFailedUrl(u) {
    var k = normalizeUrl(u);
    if (!k || !state.failedUrls[k]) return;
    delete state.failedUrls[k];
    saveFailedUrls();
  }

  function isDouyinEmptyShell(d) {
    if (!d || d.platform !== 'douyin') return false;
    var hasMedia = (Array.isArray(d.frames) && d.frames.length > 0) || (Array.isArray(d.images) && d.images.length > 0);
    if (hasMedia) return false;
    var t = String(d.title || '').trim();
    var desc = String(d.desc || '').trim();
    var isGenericTitle = !t || /^(?:抖音|抖音视频|抖音记录美好生活|抖音作品)$/.test(t);
    var isShellDesc = !desc || /已经收获了\s*0\s*个喜欢|来抖音，记录美好生活/.test(desc);
    return isGenericTitle && isShellDesc;
  }

  function saveCardMeta(url, meta) {
    if (!url || !meta) return;
    var k = normalizeUrl(url);
    state.cardMeta[k] = {
      platform: meta.platform || detectPlatformAny(k) || 'xhs',
      title: String(meta.title || '').slice(0, 80),
      author: String(meta.author || '').slice(0, 40),
      desc: String(meta.desc || '').slice(0, 90),
      thumb: meta.thumb || '',
      ts: Date.now()
    };
    var keys = Object.keys(state.cardMeta);
    if (keys.length > 40) {
      keys.sort(function (a, b) { return (state.cardMeta[a].ts || 0) - (state.cardMeta[b].ts || 0); });
      while (keys.length > 40) delete state.cardMeta[keys.shift()];
    }
    try { state.store.set(CARD_META_KEY, state.cardMeta); } catch (_) {}
  }

  function addLog(ok, msg) {
    state.logs.unshift({ ok: ok, msg: msg, time: new Date().toLocaleTimeString() });
    if (state.logs.length > 20) state.logs.length = 20;
  }

  function cleanServerBase() {
    return String(state.cfg.serverUrl || DEFAULT_CFG.serverUrl).trim().replace(/\/+$/, '');
  }

  function getCharId() {
    var c = (state.api && state.api.getCurChar) ? state.api.getCurChar() : (window.cur || null);
    return (c && (c.id || c.name)) ? String(c.id || c.name) : 'global';
  }

  function normalizeUrl(u) {
    return String(u || '').trim().replace(/[.,;!?，。；！？、；）】》"'<>]+$/, '');
  }

  function detectPlatformAny(url) {
    var u = String(url || '').toLowerCase();
    if (/(xiaohongshu\.com|xhslink\.com)/.test(u)) return 'xhs';
    if (/(douyin\.com|iesdouyin\.com)/.test(u)) return 'douyin';
    if (/(bilibili\.com|b23\.tv)/.test(u)) return 'bilibili';
    if (/mp\.weixin\.qq\.com/.test(u)) return 'wechat';
    if (/(?:^|\/\/|\.)(?:weibo\.com|weibo\.cn)(?:\/|$|\?)/.test(u)) return 'weibo';
    if (/(?:^|\/\/|\.)(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)(?:\/|$|\?)/.test(u)) return 'x';
    if (/(?:^|\/\/|\.)(?:instagram\.com|instagr\.am)(?:\/|$|\?)/.test(u)) return 'ins';
    return null;
  }

  function detectPlatform(url) {
    var p = detectPlatformAny(url);
    if (p === 'xhs' && state.cfg.enableXhs) return 'xhs';
    if (p === 'douyin' && state.cfg.enableDouyin) return 'douyin';
    if (p === 'bilibili' && state.cfg.enableBilibili) return 'bilibili';
    if (p === 'wechat' && state.cfg.enableWechat) return 'wechat';
    if (p === 'x' && state.cfg.enableX !== false && /\/status\/\d+/i.test(String(url || ''))) return 'x';
    return null;
  }

  function extractSupportedUrls(text, ignoreToggles) {
    var matches = String(text || '').match(/https?:\/\/[^\s"'<>()（）【】《》]+/gi) || [];
    var out = [];
    var seen = {};
    for (var i = 0; i < matches.length; i++) {
      var u = normalizeUrl(matches[i]);
      if (seen[u]) continue;
      if (ignoreToggles ? detectPlatformAny(u) : detectPlatform(u)) {
        seen[u] = true;
        out.push(u);
      }
    }
    return out;
  }

  function getMsgText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(function (p) { return (p && p.text) ? String(p.text) : ''; }).join('\n');
    }
    return '';
  }

  function stripUrlsFromText(text, urls) {
    var out = String(text || '');
    for (var i = 0; i < urls.length; i++) {
      if (urls[i]) out = out.split(urls[i]).join('【已本地直读链接】');
    }
    return out;
  }

  function stripUrlsFromMsgContent(content, urls) {
    if (typeof content === 'string') return stripUrlsFromText(content, urls);
    if (Array.isArray(content)) {
      return content.map(function (p) {
        if (p && p.type === 'text') return Object.assign({}, p, { text: stripUrlsFromText(p.text, urls) });
        return p;
      });
    }
    return content;
  }

  function isLikelySummaryRequest(o) {
    if (!o || !Array.isArray(o.messages) || o.messages.length !== 1) return false;
    var c = o.messages[0] && o.messages[0].content;
    if (typeof c !== 'string') return false;
    return c.indexOf('【已有固定信息】') === 0 || c.indexOf('【新聊天记录】') >= 0;
  }

  /* ==================== 轻量异步图片防卡顿压缩 ==================== */
  function compressDataUrlIfNeeded(dataUrl, maxSide, quality) {
    if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.indexOf('data:image/') !== 0) {
      return Promise.resolve(dataUrl);
    }
    if (dataUrl.length < 300000 || typeof Image === 'undefined') {
      return Promise.resolve(dataUrl);
    }
    return new Promise(function (resolve) {
      var img = new Image();
      var done = false;
      var to = setTimeout(function () { if (!done) { done = true; resolve(dataUrl); } }, 3000);
      img.onload = function () {
        clearTimeout(to);
        if (done) return;
        done = true;
        try {
          var w = img.naturalWidth || img.width || 0;
          var h = img.naturalHeight || img.height || 0;
          if (!w || !h) return resolve(dataUrl);
          var lim = maxSide || 960;
          var sc = Math.min(1, lim / Math.max(w, h));
          var cv = document.createElement('canvas');
          cv.width = Math.max(1, Math.round(w * sc));
          cv.height = Math.max(1, Math.round(h * sc));
          var ctx = cv.getContext('2d');
          ctx.drawImage(img, 0, 0, cv.width, cv.height);
          var out = cv.toDataURL('image/jpeg', quality || 0.78);
          resolve(out && out.length < dataUrl.length ? out : dataUrl);
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = function () {
        clearTimeout(to);
        if (!done) { done = true; resolve(dataUrl); }
      };
      img.src = dataUrl;
    });
  }

  async function compressImagesSequentially(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var compressed = await compressDataUrlIfNeeded(list[i], 960, 0.78);
      out.push(compressed);
      await new Promise(function (r) { setTimeout(r, 0); });
    }
    return out;
  }

  /* ==================== 多链图片名额智能分配（总图安全封顶 12 张） ==================== */
  function allocateMediaAcrossItems(parsedItems) {
    if (!state.cfg.sendImagesToAI || !parsedItems.length) return [];
    var baseCap = Math.max(
      1,
      Math.min(
        10,
        Number(state.cfg.enableVideoFrames ? Math.max(state.cfg.videoFrames, state.cfg.maxImages) : state.cfg.maxImages) || 6
      )
    );

    if (parsedItems.length === 1) {
      return (parsedItems[0].images || []).slice(0, baseCap);
    }

    var n = parsedItems.length;
    var mode = state.cfg.multiLinkMediaMode || 'split';
    var totalCap;
    var perLimit;

    if (n === 2) {
      if (mode === 'per4') {
        perLimit = 4;
        totalCap = 8;
      } else if (mode === 'per6') {
        perLimit = 6;
        totalCap = 12;
      } else {
        totalCap = baseCap;
        perLimit = Math.max(1, Math.floor(baseCap / 2));
      }
    } else {
      // 3~10 条链接时：确保每条至少保底 1 张封面/抽帧，总图数安全封顶 HARD_MAX_TOTAL_IMAGES (12)
      totalCap = mode === 'split'
        ? Math.min(HARD_MAX_TOTAL_IMAGES, Math.max(baseCap, n))
        : HARD_MAX_TOTAL_IMAGES;
      perLimit = Math.max(1, Math.floor(totalCap / n));
    }

    var buckets = parsedItems.map(function (it) {
      var imgs = Array.isArray(it.images) ? it.images : [];
      return { taken: imgs.slice(0, perLimit), rest: imgs.slice(perLimit) };
    });

    var used = 0;
    for (var i = 0; i < buckets.length; i++) used += buckets[i].taken.length;

    // 余下名额轮流补发给还有剩余图片的链接
    var remain = totalCap - used;
    var safety = 0;
    while (remain > 0 && safety < 24) {
      safety++;
      var progressed = false;
      for (var j = 0; j < buckets.length && remain > 0; j++) {
        if (buckets[j].rest.length) {
          buckets[j].taken.push(buckets[j].rest.shift());
          remain--;
          progressed = true;
        }
      }
      if (!progressed) break;
    }

    var merged = [];
    for (var k = 0; k < buckets.length; k++) {
      merged = merged.concat(buckets[k].taken);
    }
    return merged.slice(0, totalCap);
  }

  /* ==================== 分角色跨轮文字记忆 ==================== */
  function loadCharMem(charId) {
    try {
      var arr = state.store.get(MEM_KEY_PREFIX + charId, []);
      return Array.isArray(arr) ? arr : [];
    } catch (_) { return []; }
  }

  function saveCharMemEntry(charId, rawUrl, finalUrl, textBlock) {
    if (!rawUrl || !textBlock) return;
    var list = loadCharMem(charId);
    var r = normalizeUrl(rawUrl);
    var f = normalizeUrl(finalUrl || rawUrl);
    list = list.filter(function (x) { return x.rawUrl !== r && x.finalUrl !== f; });
    list.unshift({
      rawUrl: r,
      finalUrl: f,
      textBlock: String(textBlock).slice(0, 2600),
      ts: Date.now()
    });
    if (list.length > 20) list.length = 20;
    try { state.store.set(MEM_KEY_PREFIX + charId, list); } catch (_) {}
  }

  function findCharMem(charId, url) {
    var u = normalizeUrl(url);
    var list = loadCharMem(charId);
    for (var i = 0; i < list.length; i++) {
      if (list[i].rawUrl === u || list[i].finalUrl === u) return list[i];
    }
    return null;
  }

  /* ==================== 浏览器端视频抽帧兜底 ==================== */
  function extractBrowserVideoFrames(serverBase, rawVideoUrl, maxFrames) {
    return new Promise(function (resolve, reject) {
      var video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';

      var settled = false;
      var timer = setTimeout(function () {
        cleanup();
        if (!settled) { settled = true; reject(new Error('视频抽帧超时')); }
      }, 26000);

      function cleanup() {
        clearTimeout(timer);
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch (_) {}
      }

      video.onerror = function () {
        cleanup();
        if (!settled) { settled = true; reject(new Error('视频流加载失败')); }
      };

      video.onloadedmetadata = async function () {
        try {
          var dur = Number(video.duration);
          if (!isFinite(dur) || dur <= 0) dur = 12;
          var count = Math.max(2, Math.min(10, Number(maxFrames) || 6));
          var times = [];
          for (var i = 0; i < count; i++) {
            var t = ((i + 0.5) / count) * Math.max(0.2, dur - 0.15);
            times.push(Math.max(0.05, Math.min(dur - 0.05, t)));
          }
          var frames = [];
          var cv = document.createElement('canvas');
          var ctx = cv.getContext('2d');

          function seekTo(sec) {
            return new Promise(function (resSeek) {
              var done = false;
              var to = setTimeout(function () { if (!done) { done = true; resSeek(); } }, 3500);
              video.onseeked = function () {
                if (!done) { done = true; clearTimeout(to); resSeek(); }
              };
              try { video.currentTime = sec; } catch (_) { clearTimeout(to); resSeek(); }
            });
          }

          for (var k = 0; k < times.length; k++) {
            await seekTo(times[k]);
            var vw = video.videoWidth || 720;
            var vh = video.videoHeight || 1280;
            var sc = Math.min(1, 720 / Math.max(vw, vh));
            cv.width = Math.max(1, Math.round(vw * sc));
            cv.height = Math.max(1, Math.round(vh * sc));
            ctx.drawImage(video, 0, 0, cv.width, cv.height);
            frames.push(cv.toDataURL('image/jpeg', 0.76));
          }
          cleanup();
          if (!settled) { settled = true; resolve({ duration: Math.round(dur), frames: frames }); }
        } catch (err) {
          cleanup();
          if (!settled) { settled = true; reject(err); }
        }
      };

      video.src = serverBase + '/media?url=' + encodeURIComponent(rawVideoUrl);
    });
  }

  /* ==================== 请求本地解析 ==================== */
  function formatStats(stats) {
    if (!stats || typeof stats !== 'object') return '';
    var parts = [];
    if (stats.views) parts.push('播放 ' + stats.views);
    if (stats.likes) parts.push('赞 ' + stats.likes);
    if (stats.coins) parts.push('币 ' + stats.coins);
    if (stats.collects) parts.push('藏 ' + stats.collects);
    if (stats.comments) parts.push('评 ' + stats.comments);
    if (stats.shares) parts.push('转 ' + stats.shares);
    return parts.join(' · ');
  }

  function blobToDataUrl(blob) {
    return new Promise(function (resolve) {
      try {
        var fr = new FileReader();
        fr.onload = function () { resolve(typeof fr.result === 'string' ? fr.result : null); };
        fr.onerror = function () { resolve(null); };
        fr.readAsDataURL(blob);
      } catch (_) { resolve(null); }
    });
  }

  async function remoteImageToDataUrl(imgUrl) {
    if (!imgUrl || typeof imgUrl !== 'string') return null;
    if (imgUrl.indexOf('data:image/') === 0) return imgUrl;
    var candidates = [imgUrl];
    var base = cleanServerBase();
    if (base) candidates.push(base + '/media?url=' + encodeURIComponent(imgUrl));
    for (var i = 0; i < candidates.length; i++) {
      try {
        var ctrl = new AbortController();
        var to = setTimeout(function () { ctrl.abort(); }, 8000);
        var r = await fetch(candidates[i], { signal: ctrl.signal });
        clearTimeout(to);
        if (!r.ok) continue;
        var blob = await r.blob();
        if (!blob || !blob.size || blob.size > 6 * 1024 * 1024) continue;
        var dataUrl = await blobToDataUrl(blob);
        if (dataUrl && dataUrl.indexOf('data:image/') === 0) {
          return await compressDataUrlIfNeeded(dataUrl, 960, 0.78);
        }
      } catch (_) {}
    }
    return null;
  }

  async function resolveXLink(rawUrl, charId) {
    var xm = String(rawUrl).match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([^\/?#]+)\/status\/(\d+)/i);
    if (!xm) throw new Error('未识别到 X 帖子 ID');

    var ctrl = new AbortController();
    var xTimedOut = false;
    var timer = setTimeout(function () { xTimedOut = true; ctrl.abort(); }, 18000);
    var xj;
    try {
      var res = await fetch('https://api.fxtwitter.com/' + encodeURIComponent(xm[1]) + '/status/' + xm[2], { signal: ctrl.signal });
      var rawTxt = await res.text();
      try { xj = JSON.parse(rawTxt); } catch (_) { xj = null; }
      if (!res.ok || !xj || !xj.tweet) {
        throw new Error('X 推文读取失败（HTTP ' + res.status + '，请确认梯子已开启）');
      }
    } catch (err) {
      if (xTimedOut || (err && (err.name === 'AbortError' || /abort/i.test(String(err.message || err))))) {
        throw new Error('X 推文读取超时（超过 18 秒，请确认梯子通畅后重试）');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    var tw = xj.tweet;
    var screenName = (tw.author && tw.author.screen_name) || xm[1];
    var authorName = (tw.author && tw.author.name) ? (tw.author.name + ' (@' + screenName + ')') : ('@' + screenName);
    var bodyText = String(tw.text || '').trim();
    if (tw.quote && tw.quote.text) {
      var qAuthor = (tw.quote.author && (tw.quote.author.name || tw.quote.author.screen_name)) || '原推';
      bodyText += '\n\n【引用推文 · ' + qAuthor + '】\n' + String(tw.quote.text).trim();
    }
    if (bodyText.length > 2400) bodyText = bodyText.slice(0, 2400) + '…';

    var maxImgs = Math.max(1, Math.min(9, Number(state.cfg.maxImages) || 4));
    var rawImgUrls = [];
    if (state.cfg.sendImagesToAI) {
      var photos = (tw.media && Array.isArray(tw.media.photos)) ? tw.media.photos : [];
      for (var i = 0; i < photos.length && rawImgUrls.length < maxImgs; i++) {
        if (photos[i] && photos[i].url) rawImgUrls.push(photos[i].url);
      }
      if (!rawImgUrls.length && tw.media && Array.isArray(tw.media.videos) && tw.media.videos[0] && tw.media.videos[0].thumbnail_url) {
        rawImgUrls.push(tw.media.videos[0].thumbnail_url);
      }
      if (!rawImgUrls.length && tw.quote && tw.quote.media && Array.isArray(tw.quote.media.photos)) {
        for (var qi = 0; qi < tw.quote.media.photos.length && rawImgUrls.length < maxImgs; qi++) {
          if (tw.quote.media.photos[qi] && tw.quote.media.photos[qi].url) rawImgUrls.push(tw.quote.media.photos[qi].url);
        }
      }
    }
    var imgs = [];
    for (var ri = 0; ri < rawImgUrls.length; ri++) {
      var b64 = await remoteImageToDataUrl(rawImgUrls[ri]);
      if (b64) imgs.push(b64);
    }

    var st = formatStats({
      views: tw.views || '',
      likes: tw.likes || '',
      comments: tw.replies || '',
      shares: tw.retweets || ''
    });
    var modeNote = imgs.length
      ? ('（这是一条 X 推文，免 Termux 直读并附带 ' + imgs.length + ' 张原图/视频封面）')
      : '（已自动直读的 X 纯文字推文）';
    var title = (String(tw.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)) || ('@' + screenName + ' 的 X 推文');

    var textBlock = [
      '【已自动解析的 X（Twitter）推文内容】',
      modeNote,
      '作者：' + authorName,
      bodyText ? ('正文：\n' + bodyText) : '',
      st ? ('互动数据：' + st) : ''
    ].filter(Boolean).join('\n');

    var result = {
      platform: 'x',
      platformName: 'X',
      title: title,
      author: authorName,
      desc: bodyText,
      url: tw.url || rawUrl,
      textBlock: textBlock,
      comments: [],
      commentNote: '',
      images: imgs
    };

    state.cache[rawUrl] = { ts: Date.now(), result: result };
    saveCharMemEntry(charId, rawUrl, result.url, textBlock);
    saveCardMeta(rawUrl, {
      platform: 'x',
      title: title,
      author: (tw.author && (tw.author.name || screenName)) || screenName,
      desc: bodyText,
      thumb: imgs[0] || (tw.author && tw.author.avatar_url) || ''
    });
    addLog(true, '[X] ' + title.slice(0, 20) + '（' + imgs.length + ' 图）');
    scheduleCardScan();
    return result;
  }

  async function resolveLink(rawUrl, charId) {
    var cached = state.cache[rawUrl];
    if (cached && (Date.now() - cached.ts) < CACHE_TTL_MS) {
      saveCharMemEntry(charId, rawUrl, cached.result.url, cached.result.textBlock);
      return cached.result;
    }

    if (detectPlatformAny(rawUrl) === 'x') {
      return await resolveXLink(rawUrl, charId);
    }

    var base = cleanServerBase();
    if (!base) throw new Error('尚未配置本地服务地址');

    var normKey = normalizeUrl(rawUrl);
    var wantComments = state.cfg.fetchComments !== false;
    var maxComments = Math.max(1, Math.min(20, Number(state.cfg.maxComments) || 10));

    state.resolvingUrls[normKey] = Date.now();
    var ctrl = new AbortController();
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; ctrl.abort(); }, 65000);
    var d;
    try {
      var res = await fetch(base + '/parse-any', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: rawUrl,
          sendImages: !!state.cfg.sendImagesToAI,
          maxImages: Number(state.cfg.maxImages) || 4,
          enableVideoFrames: !!state.cfg.enableVideoFrames,
          frameCount: Number(state.cfg.videoFrames) || 6,
          fetchComments: wantComments,
          maxComments: maxComments
        }),
        signal: ctrl.signal
      });
      var rawTxt = await res.text();
      try { d = JSON.parse(rawTxt); } catch (_) { d = null; }
      if (!res.ok || !d || !d.ok) {
        throw new Error((d && d.error) ? d.error : ('服务返回异常 HTTP ' + res.status));
      }
    } catch (err) {
      if (timedOut || (err && (err.name === 'AbortError' || /abort/i.test(String(err.message || err))))) {
        throw new Error('抓取超时（超过 65 秒，视频较大或平台接口卡顿，可再点一次重试）');
      }
      throw err;
    } finally {
      clearTimeout(timer);
      delete state.resolvingUrls[normKey];
    }

    if (isDouyinEmptyShell(d)) {
      throw new Error('抖音返回空壳占位页（触发风控或视频失效），已跳过不发给 AI');
    }

    var frames = Array.isArray(d.frames) ? d.frames.slice() : [];
    var imgs = Array.isArray(d.images) ? d.images.slice() : [];
    var duration = Number(d.duration || 0);
    var comments = (wantComments && Array.isArray(d.comments)) ? d.comments.slice(0, maxComments) : [];

    if (state.cfg.sendImagesToAI && state.cfg.enableVideoFrames && !frames.length && d.videoUrl) {
      try {
        if (state.cfg.showToast) toast('正在截取视频连环画…');
        var bf = await extractBrowserVideoFrames(base, d.videoUrl, state.cfg.videoFrames);
        frames = bf.frames || [];
        if (bf.duration) duration = bf.duration;
      } catch (_) {}
    }

    var allMedia = state.cfg.sendImagesToAI ? (frames.length ? frames : imgs) : [];
    var cHint = comments.length ? ('，并附带 ' + comments.length + ' 条热门评论区内容，可自然结合网友评论一起互动') : '';
    var modeNote = '';
    if (frames.length && state.cfg.sendImagesToAI) {
      modeNote = '（这是一条' + (duration ? ('约 ' + duration + ' 秒的') : '') + (d.platformName || '') + '视频，附带按时间顺序均匀截取的 ' + frames.length + ' 张连环画抽帧' + cHint + '）';
    } else if (imgs.length && state.cfg.sendImagesToAI) {
      modeNote = '（这是一条' + (d.platformName || '') + '内容，附带 ' + imgs.length + ' 张配图/封面' + cHint + '）';
    } else {
      modeNote = '（已自动解析的' + (d.platformName || '') + '纯文字内容' + cHint + '）';
    }

    var st = formatStats(d.stats);
    var bodyText = String(d.desc || '').trim();
    if (bodyText.length > 2400) bodyText = bodyText.slice(0, 2400) + '…';

    var commentBlock = '';
    if (comments.length) {
      commentBlock = '热门评论区（共 ' + comments.length + ' 条）：\n' + comments.map(function (c, idx) {
        return (idx + 1) + '. ' + c;
      }).join('\n');
    }

    var textBlock = [
      '【已自动解析的' + (d.platformName || '链接') + '内容】',
      modeNote,
      '标题：' + (d.title || '（无标题）'),
      d.author ? ('作者/UP主：' + d.author) : '',
      bodyText ? ('正文/简介：\n' + bodyText) : '',
      (d.tags && d.tags.length) ? ('标签：#' + d.tags.slice(0, 8).join(' #')) : '',
      st ? ('互动数据：' + st) : '',
      commentBlock
    ].filter(Boolean).join('\n');

    var result = {
      platform: d.platform || detectPlatformAny(rawUrl) || 'xhs',
      platformName: d.platformName || '链接',
      title: d.title || '',
      author: d.author || '',
      desc: d.desc || '',
      url: d.url || rawUrl,
      textBlock: textBlock,
      comments: comments,
      commentNote: d.commentNote || '',
      images: allMedia
    };

    state.cache[rawUrl] = { ts: Date.now(), result: result };
    saveCharMemEntry(charId, rawUrl, result.url, textBlock);
    saveCardMeta(rawUrl, {
      platform: result.platform,
      title: result.title,
      author: result.author,
      desc: result.desc,
      thumb: (imgs[0] || frames[0] || '')
    });
    if (result.url && result.url !== rawUrl) {
      saveCardMeta(result.url, {
        platform: result.platform,
        title: result.title,
        author: result.author,
        desc: result.desc,
        thumb: (imgs[0] || frames[0] || '')
      });
    }
    addLog(true, '[' + result.platformName + '] ' + (result.title || rawUrl).slice(0, 20) + '（' + allMedia.length + ' 图 · ' + comments.length + ' 评）');
    scheduleCardScan();
    return result;
  }

  /* ==================== AI 分享卡片 + 内置悬浮窗预览（0 额外额度） ==================== */
  function copyTextCompat(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Promise.resolve(!!ok);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function closePreviewModal() {
    var old = document.getElementById('xqcn-preview-modal');
    if (old) {
      try {
        var vids = old.querySelectorAll('video');
        for (var i = 0; i < vids.length; i++) { vids[i].pause(); vids[i].removeAttribute('src'); vids[i].load(); }
        var frms = old.querySelectorAll('iframe');
        for (var j = 0; j < frms.length; j++) { frms[j].src = 'about:blank'; }
      } catch (_) {}
      if (old.parentNode) old.parentNode.removeChild(old);
    }
  }

  async function openPreviewModal(url, initialMeta) {
    closePreviewModal();
    var pKey = (initialMeta && initialMeta.platform) || detectPlatformAny(url) || 'xhs';
    var pm = PLATFORM_META[pKey] || PLATFORM_META.xhs;
    var base = cleanServerBase();
    var maxComments = Math.max(1, Math.min(20, Number(state.cfg.maxComments) || 10));

    var overlay = document.createElement('div');
    overlay.id = 'xqcn-preview-modal';
    overlay.className = 'xqcn-modal-mask';
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closePreviewModal();
    });

    var box = document.createElement('div');
    box.className = 'xqcn-modal-box';

    var head = document.createElement('div');
    head.className = 'xqcn-modal-head';
    var headLeft = document.createElement('div');
    headLeft.className = 'xqcn-modal-badge';
    headLeft.style.color = pm.color;
    headLeft.innerHTML = pm.svg + '<span>' + pm.name + '预览</span>';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'xqcn-modal-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭悬浮窗');
    closeBtn.addEventListener('click', closePreviewModal);
    head.appendChild(headLeft);
    head.appendChild(closeBtn);
    box.appendChild(head);

    var body = document.createElement('div');
    body.className = 'xqcn-modal-body';
    body.innerHTML = '<div class="xqcn-modal-loading">正在本地加载内容与评论区，请稍候…</div>';
    box.appendChild(body);

    var foot = document.createElement('div');
    foot.className = 'xqcn-modal-foot';
    var btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'xqcn-btn primary';
    btnCopy.textContent = '复制链接去 App 看';
    btnCopy.addEventListener('click', function () {
      copyTextCompat(url).then(function (ok) {
        toast(ok ? '已复制链接，切去对应 App 会自动打开' : '复制失败，请长按链接手动复制');
      });
    });
    var btnExt = document.createElement('button');
    btnExt.type = 'button';
    btnExt.className = 'xqcn-btn';
    btnExt.textContent = '浏览器打开';
    btnExt.addEventListener('click', function () {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
    foot.appendChild(btnCopy);
    foot.appendChild(btnExt);
    box.appendChild(foot);

    overlay.appendChild(box);
    document.body.appendChild(overlay);

    // X（Twitter）/ Instagram / 微博 专属轻预览弹窗（不走本地 Termux 解析）
    if (pm.cardOnly) {
      if (pKey === 'x') {
        var xm = String(url).match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([^\/?#]+)\/status\/(\d+)/i);
        var xData = null;
        if (xm) {
          try {
            var xCtrl = new AbortController();
            var xTo = setTimeout(function () { xCtrl.abort(); }, 8000);
            var xRes = await fetch('https://api.fxtwitter.com/' + encodeURIComponent(xm[1]) + '/status/' + xm[2], { signal: xCtrl.signal });
            clearTimeout(xTo);
            if (xRes.ok) {
              var xj = await xRes.json();
              if (xj && xj.tweet) xData = xj.tweet;
            }
          } catch (_) {}
        }
        if (!overlay.isConnected) return;
        body.innerHTML = '';
        if (xData) {
          var xtEl = document.createElement('div');
          xtEl.className = 'xqcn-modal-title';
          xtEl.textContent = (xData.author && xData.author.name) ? (xData.author.name + ' (@' + (xData.author.screen_name || xm[1]) + ')') : ('@' + xm[1]);
          body.appendChild(xtEl);

          var xStats = [];
          if (xData.likes) xStats.push('赞 ' + xData.likes);
          if (xData.retweets) xStats.push('转推 ' + xData.retweets);
          if (xData.replies) xStats.push('回复 ' + xData.replies);
          if (xStats.length) {
            var xmEl = document.createElement('div');
            xmEl.className = 'xqcn-modal-meta';
            xmEl.textContent = xStats.join(' · ');
            body.appendChild(xmEl);
          }

          if (xData.text) {
            var xdEl = document.createElement('div');
            xdEl.className = 'xqcn-modal-desc';
            xdEl.textContent = xData.text;
            body.appendChild(xdEl);
          }

          var xPhotos = (xData.media && Array.isArray(xData.media.photos)) ? xData.media.photos : [];
          if (xPhotos.length) {
            var xGal = document.createElement('div');
            xGal.className = 'xqcn-modal-gallery';
            xPhotos.slice(0, 6).forEach(function (ph) {
              if (!ph || !ph.url) return;
              var im = document.createElement('img');
              im.src = ph.url;
              im.alt = '';
              xGal.appendChild(im);
            });
            body.appendChild(xGal);
          }
          saveCardMeta(url, {
            platform: 'x',
            title: (xData.text || '').replace(/\s+/g, ' ').slice(0, 60) || ('@' + (xData.author && xData.author.screen_name || xm[1]) + ' 的 X 帖子'),
            author: (xData.author && (xData.author.name || xData.author.screen_name)) || xm[1],
            desc: xData.text || '',
            thumb: (xPhotos[0] && xPhotos[0].url) || (xData.author && xData.author.avatar_url) || ''
          });
        } else {
          var xFallback = document.createElement('div');
          xFallback.className = 'xqcn-modal-desc';
          xFallback.textContent = '已为你准备好这条 X 帖子链接，可直接点下方按钮去浏览器或 X App 查看完整内容与评论：\n\n' + url;
          body.appendChild(xFallback);
        }
        return;
      }

      body.innerHTML = '';
      var extTitle = document.createElement('div');
      extTitle.className = 'xqcn-modal-title';
      extTitle.textContent = (initialMeta && initialMeta.title) ? initialMeta.title : (pm.name + '分享内容');
      body.appendChild(extTitle);

      var extDesc = document.createElement('div');
      extDesc.className = 'xqcn-modal-desc';
      extDesc.textContent = '点击下方「浏览器打开」可直接跳转查看，或点「复制链接去 App 看」切去 ' + pm.name + ' 打开。\n\n' + url;
      body.appendChild(extDesc);
      return;
    }

    var data = null;
    var errMsg = '';
    if (base) {
      try {
        var ctrl = new AbortController();
        var to = setTimeout(function () { ctrl.abort(); }, 35000);
        var res = await fetch(base + '/parse-any', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: url,
            sendImages: true,
            maxImages: 9,
            enableVideoFrames: false,
            fetchComments: true,
            maxComments: maxComments
          }),
          signal: ctrl.signal
        });
        clearTimeout(to);
        var txt = await res.text();
        var j = null;
        try { j = JSON.parse(txt); } catch (_) {}
        if (res.ok && j && j.ok) {
          data = j;
          saveCardMeta(url, {
            platform: j.platform || pKey,
            title: j.title || '',
            author: j.author || '',
            desc: j.desc || '',
            thumb: (j.images && j.images[0]) || ''
          });
        } else {
          errMsg = (j && j.error) ? j.error : ('本地解析失败 HTTP ' + res.status);
        }
      } catch (e) {
        errMsg = (e && e.message) ? e.message : '连不上本地 Termux 服务';
      }
    } else {
      errMsg = '尚未配置 Termux 本地服务地址';
    }

    if (!overlay.isConnected) return;
    body.innerHTML = '';

    var finalUrl = (data && data.url) || url;
    var bvMatch = (data && data.bvid) ? [data.bvid] : String(finalUrl).match(/BV[0-9A-Za-z]{10}/);

    if ((pKey === 'bilibili' || (data && data.platform === 'bilibili')) && bvMatch && bvMatch[0]) {
      var playerWrap = document.createElement('div');
      playerWrap.className = 'xqcn-player-wrap';
      var ifr = document.createElement('iframe');
      ifr.src = 'https://player.bilibili.com/player.html?bvid=' + encodeURIComponent(bvMatch[0]) + '&high_quality=1&danmaku=0&autoplay=0';
      ifr.setAttribute('allowfullscreen', 'true');
      ifr.setAttribute('scrolling', 'no');
      ifr.setAttribute('frameborder', '0');
      ifr.setAttribute('sandbox', 'allow-top-navigation-by-user-activation allow-same-origin allow-forms allow-scripts allow-popups');
      playerWrap.appendChild(ifr);
      body.appendChild(playerWrap);
    } else if (data && data.videoUrl && base) {
      var vEl = document.createElement('video');
      vEl.className = 'xqcn-modal-video';
      vEl.controls = true;
      vEl.playsInline = true;
      vEl.preload = 'metadata';
      if (data.images && data.images[0]) vEl.poster = data.images[0];
      vEl.src = base + '/media?url=' + encodeURIComponent(data.videoUrl);
      body.appendChild(vEl);
    }

    if (data) {
      var tEl = document.createElement('div');
      tEl.className = 'xqcn-modal-title';
      tEl.textContent = data.title || (pm.name + '内容');
      body.appendChild(tEl);

      var metaLine = [];
      if (data.author) metaLine.push('@' + data.author);
      var stStr = formatStats(data.stats);
      if (stStr) metaLine.push(stStr);
      if (metaLine.length) {
        var mEl = document.createElement('div');
        mEl.className = 'xqcn-modal-meta';
        mEl.textContent = metaLine.join(' · ');
        body.appendChild(mEl);
      }

      if (Array.isArray(data.images) && data.images.length && !(data.videoUrl && base)) {
        var gal = document.createElement('div');
        gal.className = 'xqcn-modal-gallery';
        data.images.forEach(function (imgSrc) {
          var im = document.createElement('img');
          im.src = imgSrc;
          im.alt = '';
          gal.appendChild(im);
        });
        body.appendChild(gal);
      }

      if (data.desc) {
        var dEl = document.createElement('div');
        dEl.className = 'xqcn-modal-desc';
        dEl.textContent = data.desc;
        body.appendChild(dEl);
      }

      if (Array.isArray(data.tags) && data.tags.length) {
        var tagEl = document.createElement('div');
        tagEl.className = 'xqcn-modal-tags';
        tagEl.textContent = '#' + data.tags.slice(0, 10).join('  #');
        body.appendChild(tagEl);
      }

      if (Array.isArray(data.comments) && data.comments.length) {
        var cBox = document.createElement('div');
        cBox.className = 'xqcn-modal-comments';
        var cHead = document.createElement('div');
        cHead.className = 'xqcn-modal-ch';
        cHead.textContent = '热门评论区（' + data.comments.length + ' 条）';
        cBox.appendChild(cHead);
        data.comments.forEach(function (c) {
          var ci = document.createElement('div');
          ci.className = 'xqcn-modal-ci';
          ci.textContent = c;
          cBox.appendChild(ci);
        });
        body.appendChild(cBox);
      } else if (data.commentNote) {
        var cnBox = document.createElement('div');
        cnBox.className = 'xqcn-modal-cnote';
        cnBox.textContent = '💬 ' + data.commentNote;
        body.appendChild(cnBox);
      }
    } else {
      var errBox = document.createElement('div');
      errBox.className = 'xqcn-modal-err';
      errBox.textContent = '本地预览未获取到文字详情（' + (errMsg || '请检查 Termux 服务是否已启动') + '）。你也可以点下方「复制链接去 App 看」。';
      body.appendChild(errBox);
    }
  }

  function buildFallbackCardMeta(url, pKey) {
    if (pKey === 'x') {
      var xm = String(url).match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([^\/?#]+)(?:\/status\/(\d+))?/i);
      var handle = (xm && xm[1] && !/^(i|home|search|explore|hashtag)$/i.test(xm[1])) ? ('@' + xm[1]) : '';
      return {
        platform: 'x',
        title: handle ? (handle + (xm && xm[2] ? ' 的 X 帖子' : ' 的 X 主页')) : 'X 分享内容',
        author: handle ? handle.slice(1) : '',
        desc: '点此预览或打开 X 查看原帖'
      };
    }
    if (pKey === 'ins') {
      var isReel = /\/reel\//i.test(url);
      var isPost = /\/p\//i.test(url);
      return {
        platform: 'ins',
        title: isReel ? 'Instagram Reel 视频' : (isPost ? 'Instagram 帖子分享' : 'Instagram 分享内容'),
        author: '',
        desc: '点此打开 Instagram 或复制链接'
      };
    }
    if (pKey === 'weibo') {
      return {
        platform: 'weibo',
        title: '微博帖子分享',
        author: '',
        desc: '点此打开微博或复制链接'
      };
    }
    return null;
  }

  async function fetchLightCardMeta(url) {
    var k = normalizeUrl(url);
    if (state.cardMeta[k] && state.cardMeta[k].title) return state.cardMeta[k];
    if (state.cardFetching[k]) return null;
    var pKey = detectPlatformAny(k);
    var pm = PLATFORM_META[pKey];
    if (pm && pm.cardOnly) {
      if (pKey !== 'x') return null;
      var xm = String(k).match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([^\/?#]+)\/status\/(\d+)/i);
      if (!xm) return null;
      state.cardFetching[k] = true;
      try {
        var xCtrl = new AbortController();
        var xTo = setTimeout(function () { xCtrl.abort(); }, 6000);
        var xRes = await fetch('https://api.fxtwitter.com/' + encodeURIComponent(xm[1]) + '/status/' + xm[2], { signal: xCtrl.signal });
        clearTimeout(xTo);
        if (xRes.ok) {
          var xj = await xRes.json();
          var tw = xj && xj.tweet;
          if (tw) {
            var xPhotos = (tw.media && Array.isArray(tw.media.photos)) ? tw.media.photos : [];
            saveCardMeta(k, {
              platform: 'x',
              title: (tw.text || '').replace(/\s+/g, ' ').slice(0, 60) || ('@' + xm[1] + ' 的 X 帖子'),
              author: (tw.author && (tw.author.name || tw.author.screen_name)) || xm[1],
              desc: tw.text || '',
              thumb: (xPhotos[0] && xPhotos[0].url) || (tw.author && tw.author.avatar_url) || ''
            });
            return state.cardMeta[k];
          }
        }
      } catch (_) {
      } finally {
        delete state.cardFetching[k];
      }
      return null;
    }
    var base = cleanServerBase();
    if (!base) return null;
    state.cardFetching[k] = true;
    try {
      var ctrl = new AbortController();
      var to = setTimeout(function () { ctrl.abort(); }, 10000);
      var res = await fetch(base + '/parse-any', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: k,
          sendImages: true,
          maxImages: 1,
          enableVideoFrames: false,
          fetchComments: false
        }),
        signal: ctrl.signal
      });
      clearTimeout(to);
      var txt = await res.text();
      var d = null;
      try { d = JSON.parse(txt); } catch (_) {}
      if (res.ok && d && d.ok && !isDouyinEmptyShell(d)) {
        saveCardMeta(k, {
          platform: d.platform || detectPlatformAny(k),
          title: d.title || '',
          author: d.author || '',
          desc: d.desc || '',
          thumb: (d.images && d.images[0]) || ''
        });
        return state.cardMeta[k];
      }
    } catch (_) {
    } finally {
      delete state.cardFetching[k];
    }
    return null;
  }

  function buildShareCardEl(url, meta) {
    var pKey = (meta && meta.platform) || detectPlatformAny(url) || 'xhs';
    var pm = PLATFORM_META[pKey] || PLATFORM_META.xhs;

    var card = document.createElement('a');
    card.className = 'xqcn-share-card';
    card.href = url;
    card.setAttribute('data-xqcn-url', url);
    card.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      openPreviewModal(url, state.cardMeta[normalizeUrl(url)] || meta);
    });

    var main = document.createElement('div');
    main.className = 'xqcn-sc-main';

    var info = document.createElement('div');
    info.className = 'xqcn-sc-info';

    var effMeta = (meta && meta.title) ? meta : (buildFallbackCardMeta(url, pKey) || meta);
    var titleEl = document.createElement('div');
    titleEl.className = 'xqcn-sc-title';
    titleEl.textContent = (effMeta && effMeta.title) ? effMeta.title : (pm.name + '分享内容');

    var subEl = document.createElement('div');
    subEl.className = 'xqcn-sc-sub';
    if (effMeta && (effMeta.author || effMeta.desc)) {
      subEl.textContent = [effMeta.author ? ('@' + effMeta.author) : '', effMeta.desc ? effMeta.desc.replace(/\s+/g, ' ').slice(0, 42) : ''].filter(Boolean).join(' · ');
    } else {
      subEl.textContent = pm.cardOnly ? ('点此打开 ' + pm.name + ' 或复制链接') : ('点此在悬浮窗内直接看 ' + pm.name);
    }

    info.appendChild(titleEl);
    info.appendChild(subEl);
    main.appendChild(info);

    var thumbBox = document.createElement('div');
    thumbBox.className = 'xqcn-sc-thumb';
    thumbBox.style.background = pm.bg;
    thumbBox.style.color = pm.color;
    if (meta && meta.thumb) {
      var im = document.createElement('img');
      im.width = 52;
      im.height = 52;
      im.decoding = 'async';
      im.src = meta.thumb;
      im.alt = '';
      im.addEventListener('load', function () { keepChatPinned(false); });
      thumbBox.appendChild(im);
    } else {
      thumbBox.innerHTML = pm.svg;
    }
    main.appendChild(thumbBox);
    card.appendChild(main);

    var foot = document.createElement('div');
    foot.className = 'xqcn-sc-foot';
    var badge = document.createElement('span');
    badge.className = 'xqcn-sc-badge';
    badge.style.color = pm.color;
    badge.innerHTML = pm.svg + '<span>' + pm.name + '</span>';
    var goTxt = document.createElement('span');
    goTxt.className = 'xqcn-sc-go';
    goTxt.textContent = (pm.cardOnly && pKey !== 'x') ? '打开查看 ›' : '悬浮窗打开 ›';
    foot.appendChild(badge);
    foot.appendChild(goTxt);
    card.appendChild(foot);

    return card;
  }

  function isNearChatBottom(box) {
    if (!box) return false;
    return (box.scrollHeight - box.scrollTop - box.clientHeight) < 64;
  }

  function keepChatPinned(wasAtBottom) {
    var box = document.getElementById('msgs');
    if (!box) return;
    var triggerTs = Date.now();
    var applyPin = function () {
      var curBox = document.getElementById('msgs');
      if (!curBox) return;
      if (typeof window.pinScroll === 'function') {
        try { window.pinScroll(); } catch (_) {}
      }
      if (wasAtBottom && state.lastUserScrollTs < triggerTs) {
        curBox.scrollTop = curBox.scrollHeight;
      }
    };
    applyPin();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(applyPin);
    }
    setTimeout(applyPin, 50);
  }

  function bindUserScrollGuard() {
    if (state.scrollListenerBound) return;
    state.scrollListenerBound = true;
    state.scrollTouchListener = function (e) {
      var box = document.getElementById('msgs');
      if (box && e && e.target && box.contains(e.target)) {
        state.lastUserScrollTs = Date.now();
      }
    };
    document.addEventListener('touchstart', state.scrollTouchListener, { passive: true, capture: true });
    document.addEventListener('wheel', state.scrollTouchListener, { passive: true, capture: true });
    document.addEventListener('mousedown', state.scrollTouchListener, { passive: true, capture: true });
  }

  function unbindUserScrollGuard() {
    if (!state.scrollListenerBound || !state.scrollTouchListener) return;
    document.removeEventListener('touchstart', state.scrollTouchListener, true);
    document.removeEventListener('wheel', state.scrollTouchListener, true);
    document.removeEventListener('mousedown', state.scrollTouchListener, true);
    state.scrollTouchListener = null;
    state.scrollListenerBound = false;
  }

  function scanChatCards() {
    if (!state.active || !state.cfg.enableShareCard || state.isScanningCards) return;
    var box = document.getElementById('msgs');
    if (!box) return;
    var wasAtBottom = isNearChatBottom(box);
    var changed = false;
    state.isScanningCards = true;
    try {
      var bubbles = box.querySelectorAll('.bubble');
      for (var i = 0; i < bubbles.length; i++) {
        var b = bubbles[i];
        if (b.classList.contains('sticker')) continue;

        var row = b.closest ? b.closest('.row') : null;
        var isSelfBubble = !!(row && row.classList.contains('me'));
        if (isSelfBubble && state.cfg.enableSelfShareCard === false) {
          var oldSelfWrap = b.querySelector('.xqcn-share-wrap');
          if (oldSelfWrap && oldSelfWrap.parentNode) {
            oldSelfWrap.parentNode.removeChild(oldSelfWrap);
            changed = true;
          }
          continue;
        }

        var rawText = '';
        for (var c = 0; c < b.childNodes.length; c++) {
          var ch = b.childNodes[c];
          if (ch.nodeType === 1 && ch.classList && ch.classList.contains('xqcn-share-wrap')) continue;
          rawText += (ch.textContent || '') + ' ';
        }
        var anchors = b.querySelectorAll('a[href]');
        for (var ai = 0; ai < anchors.length; ai++) {
          if (anchors[ai].closest && anchors[ai].closest('.xqcn-share-wrap')) continue;
          var href = anchors[ai].getAttribute('href') || '';
          if (/^https?:\/\//i.test(href)) rawText += ' ' + href + ' ';
        }
        var urls = extractSupportedUrls(rawText, true);
        if (!urls.length) continue;

        var wrap = b.querySelector('.xqcn-share-wrap');
        if (!wrap) {
          wrap = document.createElement('div');
          wrap.className = 'xqcn-share-wrap';
          b.appendChild(wrap);
          changed = true;
        }

        urls.slice(0, 3).forEach(function (u) {
          var existing = wrap.querySelector('[data-xqcn-url="' + u.replace(/"/g, '\\"') + '"]');
          var meta = state.cardMeta[normalizeUrl(u)] || null;
          var wantLevel = meta ? (meta.thumb ? '2' : (meta.title ? '1' : '0')) : '0';
          if (existing) {
            var curLevel = existing.getAttribute('data-xqcn-hydrated') || '0';
            if (meta && Number(wantLevel) > Number(curLevel)) {
              var fresh = buildShareCardEl(u, meta);
              fresh.setAttribute('data-xqcn-hydrated', wantLevel);
              wrap.replaceChild(fresh, existing);
              changed = true;
            }
            return;
          }
          var card = buildShareCardEl(u, meta);
          card.setAttribute('data-xqcn-hydrated', wantLevel);
          wrap.appendChild(card);
          changed = true;

          if (!isSelfBubble && (!meta || !meta.title)) {
            fetchLightCardMeta(u).then(function (loaded) {
              if (!loaded || !wrap.isConnected) return;
              var curBox = document.getElementById('msgs');
              var atBotNow = isNearChatBottom(curBox);
              var curEl = wrap.querySelector('[data-xqcn-url="' + u.replace(/"/g, '\\"') + '"]');
              if (curEl) {
                state.isScanningCards = true;
                try {
                  var updated = buildShareCardEl(u, loaded);
                  updated.setAttribute('data-xqcn-hydrated', loaded.thumb ? '2' : '1');
                  wrap.replaceChild(updated, curEl);
                } finally {
                  state.isScanningCards = false;
                }
                keepChatPinned(atBotNow);
              }
            });
          }
        });
      }
    } finally {
      state.isScanningCards = false;
    }
    if (changed) {
      keepChatPinned(wasAtBottom);
    }
  }

  function scheduleCardScan() {
    if (state.isScanningCards) return;
    if (state.scanTimer) clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(scanChatCards, 40);
  }

  function startCardObserver() {
    stopCardObserver();
    bindUserScrollGuard();
    var target = document.getElementById('msgs') || document.body;
    if (!target || typeof MutationObserver === 'undefined') return;
    state.observer = new MutationObserver(function () {
      if (state.cfg.enableShareCard && !state.isScanningCards) scheduleCardScan();
    });
    state.observer.observe(target, { childList: true, subtree: true });
    scheduleCardScan();
  }

  function stopCardObserver() {
    if (state.observer) {
      try { state.observer.disconnect(); } catch (_) {}
      state.observer = null;
    }
    if (state.scanTimer) {
      clearTimeout(state.scanTimer);
      state.scanTimer = null;
    }
    unbindUserScrollGuard();
  }

  /* ==================== 最外层防冲突拦截器（双入口 + 冷启动防抢跑） ==================== */
  function wrapGlobalLLM(fnName) {
    if (typeof window[fnName] !== 'function') return;
    if (window[fnName].__xqCnLinkWrapper) return;
    var nextCall = window[fnName];
    var wrapped = async function (o) {
      var handler = window.__xqCnLinkActiveHandler;
      if (typeof handler === 'function' && o && !o.__xqCnProcessed) {
        try {
          o = await handler(o);
          if (o && typeof o === 'object') o.__xqCnProcessed = true;
        } catch (err) {
          console.warn('[国内链接全家桶] preProcess error (' + fnName + '):', err);
        }
      }
      return nextCall.call(this, o);
    };
    wrapped.__xqCnLinkWrapper = true;
    window[fnName] = wrapped;
  }

  function ensureOutermostWrapper() {
    wrapGlobalLLM('callLLM');
    wrapGlobalLLM('callLLMRaw');
  }

  function bindRearmClickGuard() {
    if (state.rearmClickListener) return;
    state.rearmClickListener = function (e) {
      var t = e && e.target;
      if (!t || !t.closest) return;
      if (t.closest('#b-wait, #b-send, #xqcall-reply-btn')) {
        ensureOutermostWrapper();
      }
    };
    document.addEventListener('click', state.rearmClickListener, true);
  }

  function unbindRearmClickGuard() {
    if (!state.rearmClickListener) return;
    document.removeEventListener('click', state.rearmClickListener, true);
    state.rearmClickListener = null;
  }

  async function preProcessCallLLM(o) {
    if (!state.active || !state.cfg.enabled) return o;
    if (!o || !Array.isArray(o.messages) || !o.messages.length) return o;
    if (state.cfg.skipSummary && isLikelySummaryRequest(o)) return o;

    var charId = getCharId();
    var nextMsgs = o.messages.slice();
    var nextSystem = String(o.system || '');
    var modified = false;

    var lastUserIdx = -1;
    for (var i = nextMsgs.length - 1; i >= 0; i--) {
      if (nextMsgs[i] && nextMsgs[i].role === 'user') { lastUserIdx = i; break; }
    }
    if (lastUserIdx < 0) return o;

    // 扫描末尾连续发送的所有用户消息，最多支持 10 条链接依次解析
    var burstStart = lastUserIdx;
    while (burstStart > 0 && nextMsgs[burstStart - 1] && nextMsgs[burstStart - 1].role === 'user') {
      burstStart--;
    }

    var curUrls = [];
    var seenBurstUrl = {};
    for (var bi = burstStart; bi <= lastUserIdx; bi++) {
      var found = extractSupportedUrls(getMsgText(nextMsgs[bi].content), false);
      for (var fi = 0; fi < found.length; fi++) {
        if (!seenBurstUrl[found[fi]]) {
          seenBurstUrl[found[fi]] = true;
          curUrls.push(found[fi]);
        }
      }
    }

    // 插话漏读自动补救：向前回看最近 4 条消息，若发现用户在 AI 回复中途插发的链接从未解析过，自动拉进本轮补读
    var lookbackN = Math.max(0, Math.min(20, Number(state.cfg.catchupLookback != null ? state.cfg.catchupLookback : 8)));
    var catchupStart = Math.max(0, burstStart - lookbackN);
    for (var ci = catchupStart; ci < burstStart; ci++) {
      if (!nextMsgs[ci] || nextMsgs[ci].role !== 'user') continue;
      var prevFound = extractSupportedUrls(getMsgText(nextMsgs[ci].content), false);
      for (var pfi = 0; pfi < prevFound.length; pfi++) {
        var puCatch = prevFound[pfi];
        if (seenBurstUrl[puCatch]) continue;
        var hasCached = !!(state.cache[puCatch] && (Date.now() - state.cache[puCatch].ts) < CACHE_TTL_MS);
        var hasMem = !!findCharMem(charId, puCatch);
        var hasFailed = !!state.failedUrls[normalizeUrl(puCatch)];
        if (!hasCached && !hasMem && !hasFailed) {
          seenBurstUrl[puCatch] = true;
          curUrls.push(puCatch);
        }
      }
    }

    var freshSet = {};

    if (curUrls.length) {
      var blocks = [];
      var parsedItems = [];
      var parsedRawUrls = [];
      var targetUrls = curUrls.slice(0, MAX_LINKS_PER_TURN);

      for (var k = 0; k < targetUrls.length; k++) {
        var u = targetUrls[k];
        try {
          if (state.cfg.showToast) {
            toast(targetUrls.length > 1 ? ('正在直读第 ' + (k + 1) + '/' + targetUrls.length + ' 条链接…') : '正在本地直读链接与评论区…');
          }
          var parsed = await resolveLink(u, charId);
          clearFailedUrl(u);
          freshSet[u] = true;
          freshSet[normalizeUrl(parsed.url)] = true;
          parsedRawUrls.push(u);
          blocks.push((targetUrls.length > 1 ? ('【第 ' + (k + 1) + ' 条链接】\n') : '') + parsed.textBlock);
          parsedItems.push(parsed);
        } catch (err) {
          markFailedUrl(u);
          var em = (err && err.message) ? err.message : String(err);
          addLog(false, '直读失败：' + em.slice(0, 40));
          if (state.cfg.showToast) toast('本地解析失败：' + em.slice(0, 28));
        }
      }

      if (blocks.length) {
        for (var si = catchupStart; si < lastUserIdx; si++) {
          if (nextMsgs[si] && nextMsgs[si].role === 'user') {
            nextMsgs[si] = Object.assign({}, nextMsgs[si], {
              content: stripUrlsFromMsgContent(nextMsgs[si].content, parsedRawUrls)
            });
          }
        }

        var extra = '\n\n' + blocks.join('\n\n');
        var rawPicked = allocateMediaAcrossItems(parsedItems);
        var picked = rawPicked.length ? await compressImagesSequentially(rawPicked) : [];
        var lastMsg = nextMsgs[lastUserIdx];

        if (picked.length) {
          var parts = [];
          if (typeof lastMsg.content === 'string') {
            parts.push({ type: 'text', text: stripUrlsFromText(lastMsg.content, parsedRawUrls) + extra });
          } else if (Array.isArray(lastMsg.content)) {
            parts = stripUrlsFromMsgContent(lastMsg.content, parsedRawUrls).slice();
            parts.push({ type: 'text', text: extra });
          } else {
            parts.push({ type: 'text', text: extra });
          }
          for (var p = 0; p < picked.length; p++) {
            if (typeof picked[p] === 'string' && picked[p].indexOf('data:image/') === 0) {
              parts.push({ type: 'image_url', image_url: { url: picked[p] } });
            }
          }
          nextMsgs[lastUserIdx] = Object.assign({}, lastMsg, { content: parts });
        } else {
          if (typeof lastMsg.content === 'string') {
            nextMsgs[lastUserIdx] = Object.assign({}, lastMsg, {
              content: stripUrlsFromText(lastMsg.content, parsedRawUrls) + extra
            });
          } else if (Array.isArray(lastMsg.content)) {
            nextMsgs[lastUserIdx] = Object.assign({}, lastMsg, {
              content: stripUrlsFromMsgContent(lastMsg.content, parsedRawUrls).concat([{ type: 'text', text: extra }])
            });
          }
        }

        nextSystem += '\n\n【重要】用户本轮发来的链接已通过本地直读完整解析并附在消息中（含正文、画面及可用热门评论区），请直接结合内容与网友热评自然回应，绝对不要再调用任何联网搜索、网页读取或 MCP 工具去查用户发来的这条链接（仅当用户同时明确要求你搜其他新内容分享时，才可针对新主题调用搜索）。';
        modified = true;
      }
    }

    if (state.cfg.rememberInChat !== false) {
      var minIdx = Math.max(0, burstStart - 16);
      var recalls = [];
      var used = {};
      for (var j = burstStart - 1; j >= minIdx && recalls.length < 3; j--) {
        if (!nextMsgs[j] || nextMsgs[j].role !== 'user') continue;
        var prevUrls = extractSupportedUrls(getMsgText(nextMsgs[j].content), false);
        for (var m = prevUrls.length - 1; m >= 0 && recalls.length < 3; m--) {
          var pu = prevUrls[m];
          if (freshSet[pu] || used[pu]) continue;
          var mem = findCharMem(charId, pu);
          if (mem && mem.textBlock) {
            used[pu] = true;
            recalls.push(String(mem.textBlock).slice(0, 1800));
          }
        }
      }
      if (recalls.length) {
        nextSystem += '\n\n【本对话近期发过的链接文字回顾（仅用于用户追问细节时自然参考，不要主动重复复述）】\n' + recalls.reverse().join('\n---\n');
        modified = true;
      }
    }

    if (!modified) return o;
    return Object.assign({}, o, { system: nextSystem, messages: nextMsgs });
  }

  /* ==================== 全屏马卡龙设置页 + 分享卡片样式 ==================== */
  function injectCss() {
    var css = [
      '#' + SCREEN_ID + ':not(.active) { display: none !important; }',
      '#' + SCREEN_ID + ' { background: radial-gradient(circle at 12% 4%, #fff0f5 0%, #f9f7fc 46%, #eef6ff 100%) !important; }',
      '#' + SCREEN_ID + ' .scroll { padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px); }',
      '#' + SCREEN_ID + '-body { padding: 14px 16px 44px !important; }',
      '.xqcn-top { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px; }',
      '.xqcn-back { width:36px; height:36px; border-radius:50%; border:1px solid rgba(15,23,42,.08); background:rgba(255,255,255,.88); font-size:20px; color:#1f2937; cursor:pointer; display:flex; align-items:center; justify-content:center; }',
      '.xqcn-pill { height:34px; padding:0 14px; border-radius:999px; border:1px solid rgba(15,23,42,.09); background:rgba(255,255,255,.92); color:#1f2937; font-size:13px; font-weight:600; cursor:pointer; }',
      '.xqcn-pill.dark { background:#181d2b; color:#fff; border-color:#181d2b; }',
      '.xqcn-hero { margin:4px 2px 14px; }',
      '.xqcn-title { font-size:23px; font-weight:800; color:#181d2b; margin:0 0 4px; letter-spacing:-.02em; }',
      '.xqcn-sub { font-size:12.5px; color:#64748b; margin:0; line-height:1.45; }',
      '.xqcn-card { background:rgba(255,255,255,.9); border:1px solid rgba(15,23,42,.06); border-radius:20px; padding:14px; margin-bottom:13px; display:flex; flex-direction:column; gap:11px; }',
      '.xqcn-row { display:flex; align-items:center; justify-content:space-between; gap:12px; font-size:13.5px; color:#1f2937; }',
      '.xqcn-row small { display:block; font-size:11.5px; color:#64748b; margin-top:2px; line-height:1.45; }',
      '.xqcn-label { font-size:12.5px; font-weight:700; color:#334155; }',
      '.xqcn-input, .xqcn-select, .xqcn-textarea { width:100%; box-sizing:border-box; border-radius:12px; border:1px solid #d8dee9; background:#f8fafc; padding:10px 12px; font-size:13px; color:#181d2b; outline:none; font-family:inherit; }',
      '.xqcn-textarea { min-height:60px; resize:vertical; line-height:1.4; }',
      '.xqcn-btn-row { display:flex; gap:8px; flex-wrap:wrap; }',
      '.xqcn-btn { flex:1; min-width:100px; height:38px; border-radius:12px; border:1px solid #dbe2ec; background:#fff; color:#1f2937; font-size:13.5px; font-weight:600; cursor:pointer; }',
      '.xqcn-btn.primary { background:#181d2b; color:#fff; border-color:#181d2b; }',
      '.xqcn-thumbs { display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; margin-top:8px; }',
      '.xqcn-thumbs img { width:100%; aspect-ratio:1/1; object-fit:cover; border-radius:10px; background:#f1f5f9; }',
      '.xqcn-pre { margin:6px 0 0; padding:10px; border-radius:12px; background:#1e293b !important; border:1px solid #334155; color:#f8fafc !important; font-size:12px; white-space:pre-wrap; word-break:break-all; max-height:220px; overflow:auto; }',
      '.xqcn-share-wrap { display:flex; flex-direction:column; gap:8px; margin-top:8px; }',
      '.xqcn-share-card { display:block; text-decoration:none !important; background:#ffffff; color:#1e293b !important; border-radius:14px; padding:11px 12px 8px; box-shadow:0 2px 10px rgba(15,23,42,.08); border:1px solid rgba(15,23,42,.06); min-width:210px; max-width:265px; min-height:92px; box-sizing:border-box; text-align:left; transition:transform .12s; }',
      '.xqcn-share-card:active { transform:scale(.98); }',
      '.xqcn-sc-main { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; }',
      '.xqcn-sc-info { flex:1; min-width:0; }',
      '.xqcn-sc-title { font-size:13.5px; font-weight:700; color:#0f172a; line-height:1.35; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; word-break:break-word; }',
      '.xqcn-sc-sub { font-size:11.5px; color:#64748b; line-height:1.35; margin-top:4px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; word-break:break-word; }',
      '.xqcn-sc-thumb { width:52px; height:52px; aspect-ratio:1/1; flex-shrink:0; border-radius:10px; overflow:hidden; display:flex; align-items:center; justify-content:center; }',
      '.xqcn-sc-thumb img { width:100%; height:100%; object-fit:cover; display:block; }',
      '.xqcn-sc-foot { display:flex; align-items:center; justify-content:space-between; margin-top:8px; padding-top:6px; border-top:1px solid rgba(148,163,184,.18); font-size:11px; }',
      '.xqcn-sc-badge { display:inline-flex; align-items:center; gap:4px; font-weight:700; }',
      '.xqcn-sc-go { color:#94a3b8; font-weight:500; }',
      '.xqcn-modal-mask { position:fixed; inset:0; z-index:99999; background:rgba(15,23,42,.58); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); display:flex; align-items:center; justify-content:center; padding:16px; box-sizing:border-box; }',
      '.xqcn-modal-box { width:100%; max-width:440px; max-height:84vh; background:#ffffff; border-radius:22px; overflow:hidden; display:flex; flex-direction:column; box-shadow:0 20px 50px rgba(15,23,42,.32); }',
      '.xqcn-modal-head { display:flex; align-items:center; justify-content:space-between; padding:12px 14px; border-bottom:1px solid #eef2f7; background:#f8fafc; }',
      '.xqcn-modal-badge { display:inline-flex; align-items:center; gap:6px; font-size:14px; font-weight:700; }',
      '.xqcn-modal-close { width:32px; height:32px; border-radius:50%; border:none; background:#e2e8f0; color:#1e293b; font-size:20px; line-height:1; cursor:pointer; display:flex; align-items:center; justify-content:center; }',
      '.xqcn-modal-body { flex:1; overflow-y:auto; padding:14px; -webkit-overflow-scrolling:touch; display:flex; flex-direction:column; gap:10px; }',
      '.xqcn-modal-loading { padding:34px 12px; text-align:center; color:#64748b; font-size:13.5px; }',
      '.xqcn-player-wrap { position:relative; width:100%; padding-top:56.25%; border-radius:14px; overflow:hidden; background:#000; }',
      '.xqcn-player-wrap iframe { position:absolute; inset:0; width:100%; height:100%; border:0; }',
      '.xqcn-modal-video { width:100%; max-height:46vh; border-radius:14px; background:#000; display:block; }',
      '.xqcn-modal-title { font-size:16px; font-weight:800; color:#0f172a; line-height:1.4; }',
      '.xqcn-modal-meta { font-size:12px; color:#64748b; }',
      '.xqcn-modal-gallery { display:flex; flex-direction:column; gap:8px; }',
      '.xqcn-modal-gallery img { width:100%; border-radius:12px; display:block; background:#f1f5f9; }',
      '.xqcn-modal-desc { font-size:13.5px; color:#334155; line-height:1.65; white-space:pre-wrap; word-break:break-word; }',
      '.xqcn-modal-tags { font-size:12px; color:#2563eb; line-height:1.5; }',
      '.xqcn-modal-comments { background:#f8fafc; border-radius:12px; padding:10px 12px; display:flex; flex-direction:column; gap:8px; }',
      '.xqcn-modal-ch { font-size:12.5px; font-weight:700; color:#334155; }',
      '.xqcn-modal-ci { font-size:12.5px; color:#334155; line-height:1.5; white-space:pre-wrap; word-break:break-word; padding-bottom:7px; border-bottom:1px dashed #e2e8f0; }',
      '.xqcn-modal-ci:last-child { padding-bottom:0; border-bottom:none; }',
      '.xqcn-modal-cnote { font-size:12px; color:#64748b; background:#f8fafc; padding:8px 10px; border-radius:10px; line-height:1.45; }',
      '.xqcn-modal-err { padding:12px; border-radius:12px; background:#fef2f2; color:#991b1b; font-size:12.5px; line-height:1.5; }',
      '.xqcn-modal-foot { display:flex; gap:8px; padding:11px 14px; border-top:1px solid #eef2f7; background:#f8fafc; }'
    ].join('\n');
    var old = document.getElementById(STYLE_ID);
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = css;
    document.head.appendChild(st);
  }

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function makeToggle(initVal, onChange) {
    if (typeof window.switchEl === 'function') return window.switchEl(!!initVal, onChange).el;
    var val = !!initVal;
    var b = h('button', 'xqcn-pill' + (val ? ' dark' : ''), val ? '已开启' : '已关闭');
    b.type = 'button';
    b.addEventListener('click', function () {
      val = !val;
      b.className = 'xqcn-pill' + (val ? ' dark' : '');
      b.textContent = val ? '已开启' : '已关闭';
      onChange(val);
    });
    return b;
  }

  function openTestLinkSheet() {
    var box = h('div');
    var title = h('h3', '', '实测一条国内链接（含评论区）');
    title.style.cssText = 'margin:0 0 8px;font-size:16px;';
    box.appendChild(title);

    var inp = h('input', 'xqcn-input');
    inp.placeholder = '粘贴 B站 / 小红书 / 抖音 / 公众号 / X 推文链接';
    box.appendChild(inp);

    var outTxt = h('pre', 'xqcn-pre', '粘贴链接后点「开始解析」即可预览文字、热评和抽帧图');
    var thumbs = h('div', 'xqcn-thumbs');
    box.appendChild(outTxt);
    box.appendChild(thumbs);

    var row = h('div', 'xqcn-btn-row');
    row.style.marginTop = '10px';
    var btnGo = h('button', 'xqcn-btn primary', '开始解析');
    btnGo.type = 'button';
    btnGo.addEventListener('click', async function () {
      var urls = extractSupportedUrls(inp.value, false);
      if (!urls.length) { toast('未检测到已启用的平台链接'); return; }
      var u = urls[0];
      outTxt.textContent = '解析中，请稍候（正在抓取正文、评论区与画面）…';
      thumbs.innerHTML = '';
      try {
        delete state.cache[u];
        var res = await resolveLink(u, getCharId());
        var previewText = res.textBlock;
        if (!res.comments.length && res.commentNote) {
          previewText += '\n\n（评论区提示：' + res.commentNote + '）';
        }
        outTxt.textContent = previewText;
        (res.images || []).forEach(function (src) {
          var im = document.createElement('img');
          im.src = src;
          thumbs.appendChild(im);
        });
        renderPage();
      } catch (e) {
        outTxt.textContent = '解析失败：' + (e && e.message ? e.message : String(e));
      }
    });
    var btnClose = h('button', 'xqcn-btn', '关闭');
    btnClose.type = 'button';
    btnClose.addEventListener('click', function () { state.api.closeSheet(); });
    row.appendChild(btnGo);
    row.appendChild(btnClose);
    box.appendChild(row);
    state.api.openSheet([box]);
  }

  function addToggleRow(card, title, sub, val, onChange) {
    var row = h('div', 'xqcn-row');
    var txt = h('div');
    txt.innerHTML = '<strong>' + title + '</strong><small>' + sub + '</small>';
    row.appendChild(txt);
    row.appendChild(makeToggle(val, onChange));
    card.appendChild(row);
  }

  function renderPage(bodyEl) {
    var body = bodyEl || document.getElementById(SCREEN_ID + '-body');
    if (!body) return;
    body.innerHTML = '';

    var top = h('div', 'xqcn-top');
    var backBtn = h('button', 'xqcn-back', '‹');
    backBtn.type = 'button';
    backBtn.addEventListener('click', function () { if (state.api && state.api.back) state.api.back(); });
    var btnTestLink = h('button', 'xqcn-pill dark', '实测链接');
    btnTestLink.type = 'button';
    btnTestLink.addEventListener('click', openTestLinkSheet);
    top.appendChild(backBtn);
    top.appendChild(btnTestLink);
    body.appendChild(top);

    var hero = h('div', 'xqcn-hero');
    hero.appendChild(h('h2', 'xqcn-title', '国内链接全家桶直读'));
    hero.appendChild(h('p', 'xqcn-sub', 'v' + EXT_VER + ' · 热门评论区 · 单轮最多 10 条连发不漏读 · 异步防卡顿'));
    body.appendChild(hero);

    // 卡片 1：Termux 地址
    var c1 = h('div', 'xqcn-card');
    c1.appendChild(h('div', 'xqcn-label', 'Termux 本地服务地址（127.0.0.1 是手机本机，8787 是门牌号）'));
    var inpUrl = h('input', 'xqcn-input');
    inpUrl.placeholder = 'http://127.0.0.1:8787';
    inpUrl.value = state.cfg.serverUrl || DEFAULT_CFG.serverUrl;
    c1.appendChild(inpUrl);

    var btnRow = h('div', 'xqcn-btn-row');
    var btnSave = h('button', 'xqcn-btn primary', '保存并测试连通');
    btnSave.type = 'button';
    btnSave.addEventListener('click', async function () {
      var u = inpUrl.value.trim().replace(/\/+$/, '') || DEFAULT_CFG.serverUrl;
      if (!/^https?:\/\//i.test(u)) { toast('请填入以 http:// 或 https:// 开头的地址'); return; }
      state.cfg.serverUrl = u;
      saveCfg();
      toast('正在测试本地服务…');
      try {
        var r = await fetch(u + '/health');
        var j = await r.json();
        if (j && j.ok) {
          toast('连接成功（v' + (j.version || '?') + '，Cookie：小红书' + (j.hasXhsCookie ? '✓' : '×') + ' 抖音' + (j.hasDouyinCookie ? '✓' : '×') + ' B站' + (j.hasBiliCookie ? '✓' : '×') + '）');
        } else {
          toast('地址已保存，但服务返回异常');
        }
      } catch (e) {
        toast('连不上本地服务，请先在 Termux 敲 xhs 启动');
      }
    });
    btnRow.appendChild(btnSave);
    c1.appendChild(btnRow);
    body.appendChild(c1);

    // 卡片 2：平台开关
    var cPlat = h('div', 'xqcn-card');
    cPlat.appendChild(h('div', 'xqcn-label', '启用解析平台'));
    addToggleRow(cPlat, '小红书', '图文笔记 + 视频连环画抽帧 + 首屏热评', state.cfg.enableXhs, function (v) { state.cfg.enableXhs = !!v; saveCfg(); });
    addToggleRow(cPlat, '抖音', '视频连环画抽帧 + 图文 + 配乐文案（评论随风控软尝试）', state.cfg.enableDouyin, function (v) { state.cfg.enableDouyin = !!v; saveCfg(); });
    addToggleRow(cPlat, 'B站', '视频简介 + 分P目录 + 封面 + WBI 高赞热评与置顶', state.cfg.enableBilibili, function (v) { state.cfg.enableBilibili = !!v; saveCfg(); });
    addToggleRow(cPlat, '微信公众号', '完整文章正文 + 封面与配图', state.cfg.enableWechat, function (v) { state.cfg.enableWechat = !!v; saveCfg(); });
    addToggleRow(cPlat, 'X（Twitter）', '免开 Termux 直读推文正文、引用推文与高清原图（需开梯子）', state.cfg.enableX !== false, function (v) { state.cfg.enableX = !!v; saveCfg(); });
    body.appendChild(cPlat);

    // 卡片 3：解析、评论区、卡片与抽帧自定义
    var c2 = h('div', 'xqcn-card');
    c2.appendChild(h('div', 'xqcn-label', '解析、评论区与抽帧自定义'));

    addToggleRow(c2, '启用链接自动直读', '抢在 MCP 之前优先本地解析，单轮最多连发 10 条依次直读，全程只花 1 次请求', state.cfg.enabled, function (v) { state.cfg.enabled = !!v; saveCfg(); });
    addToggleRow(c2, '抓取热门评论区给 AI 看', 'B站最稳（含置顶和楼中楼），小红书提取首屏热评，抖音软兜底', state.cfg.fetchComments !== false, function (v) {
      state.cfg.fetchComments = !!v;
      state.cache = {};
      saveCfg();
    });

    var rCmt = h('div', 'xqcn-row');
    var rCmtT = h('div');
    rCmtT.innerHTML = '<strong>热门评论最多抓几条</strong><small>控制带给 AI 和悬浮窗展示的热评条数，推荐 10 条</small>';
    var selC = h('select', 'xqcn-select');
    selC.style.width = '92px';
    [5, 10, 15, 20].forEach(function (n) {
      var o = document.createElement('option');
      o.value = String(n); o.textContent = n + ' 条';
      if (Number(state.cfg.maxComments || 10) === n) o.selected = true;
      selC.appendChild(o);
    });
    selC.addEventListener('change', function () {
      state.cfg.maxComments = Number(selC.value);
      state.cache = {};
      saveCfg();
    });
    rCmt.appendChild(rCmtT);
    rCmt.appendChild(selC);
    c2.appendChild(rCmt);

    addToggleRow(c2, 'AI 分享链接卡片 + 内置悬浮窗', '给 AI 发来的小红书/抖音/B站/公众号/微博/X/Ins 链接渲染卡片，点开支持悬浮窗预览', state.cfg.enableShareCard !== false, function (v) {
      state.cfg.enableShareCard = !!v;
      saveCfg();
      if (v) scheduleCardScan();
    });
    addToggleRow(c2, '我发出的链接也显示卡片', '纯被动刷新（绝不抢跑发请求，连发多条零冲突），等 AI 解析完自动亮出标题和封面', state.cfg.enableSelfShareCard !== false, function (v) {
      state.cfg.enableSelfShareCard = !!v;
      saveCfg();
      scheduleCardScan();
    });
    addToggleRow(c2, '发图片 / 视频抽帧给模型', 'Gemini / GPT-4o / Claude 等识图模型保持开启；纯文本模型请关掉避免报错', state.cfg.sendImagesToAI, function (v) { state.cfg.sendImagesToAI = !!v; saveCfg(); });
    addToggleRow(c2, '视频自动抽帧（连环画）', '关闭后视频只发封面图 + 文案，更省流量与 Token', state.cfg.enableVideoFrames, function (v) { state.cfg.enableVideoFrames = !!v; saveCfg(); });

    var r3 = h('div', 'xqcn-row');
    var r3t = h('div');
    r3t.innerHTML = '<strong>单条视频最多抽帧数</strong><small>小红书/抖音视频按时间均匀截帧，推荐 6 帧</small>';
    var selF = h('select', 'xqcn-select');
    selF.style.width = '92px';
    [4, 6, 8, 10].forEach(function (n) {
      var o = document.createElement('option');
      o.value = String(n); o.textContent = n + ' 帧';
      if (Number(state.cfg.videoFrames) === n) o.selected = true;
      selF.appendChild(o);
    });
    selF.addEventListener('change', function () { state.cfg.videoFrames = Number(selF.value); saveCfg(); });
    r3.appendChild(r3t);
    r3.appendChild(selF);
    c2.appendChild(r3);

    var r4 = h('div', 'xqcn-row');
    var r4t = h('div');
    r4t.innerHTML = '<strong>单条图文最多发几张图</strong><small>控制图文笔记/文章附带的图片数量，省 Token</small>';
    var selI = h('select', 'xqcn-select');
    selI.style.width = '92px';
    [2, 4, 6, 9].forEach(function (n) {
      var o = document.createElement('option');
      o.value = String(n); o.textContent = n + ' 张';
      if (Number(state.cfg.maxImages) === n) o.selected = true;
      selI.appendChild(o);
    });
    selI.addEventListener('change', function () { state.cfg.maxImages = Number(selI.value); saveCfg(); });
    r4.appendChild(r4t);
    r4.appendChild(selI);
    c2.appendChild(r4);

    var rMulti = h('div', 'xqcn-row');
    var rMultiT = h('div');
    rMultiT.innerHTML = '<strong>同时发多条链接时图片配额</strong><small>发 3~10 条时每条保底 1 张图，总图数安全封顶 12 张并异步压缩防卡顿</small>';
    var selM = h('select', 'xqcn-select');
    selM.style.width = '126px';
    [
      ['split', '自动平分'],
      ['per4', '双链各 4 张'],
      ['per6', '双链各 6 张']
    ].forEach(function (pair) {
      var o = document.createElement('option');
      o.value = pair[0];
      o.textContent = pair[1];
      if ((state.cfg.multiLinkMediaMode || 'split') === pair[0]) o.selected = true;
      selM.appendChild(o);
    });
    selM.addEventListener('change', function () {
      state.cfg.multiLinkMediaMode = selM.value;
      saveCfg();
    });
    rMulti.appendChild(rMultiT);
    rMulti.appendChild(selM);
    c2.appendChild(rMulti);

    var rCatch = h('div', 'xqcn-row');
    var rCatchT = h('div');
    rCatchT.innerHTML = '<strong>插话漏读回看条数</strong><small>AI 回复中途插发的链接未读时，下一轮最多往回找几条补读</small>';
    var selCatch = h('select', 'xqcn-select');
    selCatch.style.width = '112px';
    [
      [0, '关闭'],
      [4, '4 条'],
      [8, '8 条（推荐）'],
      [12, '12 条'],
      [20, '20 条']
    ].forEach(function (pair) {
      var o = document.createElement('option');
      o.value = String(pair[0]);
      o.textContent = pair[1];
      if (Number(state.cfg.catchupLookback != null ? state.cfg.catchupLookback : 8) === pair[0]) o.selected = true;
      selCatch.appendChild(o);
    });
    selCatch.addEventListener('change', function () {
      state.cfg.catchupLookback = Number(selCatch.value);
      saveCfg();
    });
    rCatch.appendChild(rCatchT);
    rCatch.appendChild(selCatch);
    c2.appendChild(rCatch);

    addToggleRow(c2, '跨轮记住文字细节', '后续追问链接与评论内容时自动带回纯文字回顾（按角色隔离，不重发图片）', state.cfg.rememberInChat !== false, function (v) { state.cfg.rememberInChat = !!v; saveCfg(); });
    body.appendChild(c2);

    // 卡片 4：本机小号 Cookie 配置（仅发给 127.0.0.1 存本机）
    var cCk = h('div', 'xqcn-card');
    cCk.appendChild(h('div', 'xqcn-label', '本机小号 Cookie（可选 · 仅存手机 Termux 本机，不上传云端）'));
    var ckHint = h('div', '', '只填小号 Cookie！B站填后可稳定拉取更多热评；小红书/抖音填后可减少登录拦截；全部留空也能直接用。');
    ckHint.style.cssText = 'font-size:11.5px;color:#64748b;line-height:1.45;';
    cCk.appendChild(ckHint);

    var taBili = h('textarea', 'xqcn-textarea');
    taBili.placeholder = '粘贴 B站网页版小号 Cookie（留空表示不修改）';
    cCk.appendChild(taBili);

    var taXhs = h('textarea', 'xqcn-textarea');
    taXhs.placeholder = '粘贴小红书网页版小号 Cookie（留空表示不修改）';
    cCk.appendChild(taXhs);

    var taDy = h('textarea', 'xqcn-textarea');
    taDy.placeholder = '粘贴抖音网页版小号 Cookie（留空表示不修改）';
    cCk.appendChild(taDy);

    var ckRow = h('div', 'xqcn-btn-row');
    var btnSaveCk = h('button', 'xqcn-btn primary', '保存到手机 Termux');
    btnSaveCk.type = 'button';
    btnSaveCk.addEventListener('click', async function () {
      var payload = {};
      if (taBili.value.trim()) payload.bilibili = taBili.value.trim();
      if (taXhs.value.trim()) payload.xhs = taXhs.value.trim();
      if (taDy.value.trim()) payload.douyin = taDy.value.trim();
      if (!payload.bilibili && !payload.xhs && !payload.douyin) { toast('请先粘贴至少一个平台的 Cookie'); return; }
      try {
        var r = await fetch(cleanServerBase() + '/cookies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        var j = await r.json();
        if (r.ok && j && j.ok) {
          taBili.value = '';
          taXhs.value = '';
          taDy.value = '';
          toast('已安全保存到本机（B站' + (j.hasBiliCookie ? '✓' : '×') + ' 小红书' + (j.hasXhsCookie ? '✓' : '×') + ' 抖音' + (j.hasDouyinCookie ? '✓' : '×') + '）');
        } else {
          toast('保存失败，请确认 Termux 已升级到 v2.5.0');
        }
      } catch (e) {
        toast('连不上 Termux，请先启动 xhs 后再保存');
      }
    });

    var btnClearCk = h('button', 'xqcn-btn', '清空本机 Cookie');
    btnClearCk.type = 'button';
    btnClearCk.addEventListener('click', async function () {
      try {
        var r = await fetch(cleanServerBase() + '/cookies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bilibili: '', xhs: '', douyin: '' })
        });
        var j = await r.json();
        if (r.ok && j && j.ok) toast('已清空本机保存的 Cookie');
      } catch (e) {
        toast('连不上 Termux，清空失败');
      }
    });
    ckRow.appendChild(btnSaveCk);
    ckRow.appendChild(btnClearCk);
    cCk.appendChild(ckRow);
    body.appendChild(cCk);

    // 卡片 5：最近解析记录
    if (state.logs.length) {
      var c3 = h('div', 'xqcn-card');
      c3.appendChild(h('div', 'xqcn-label', '最近解析记录'));
      state.logs.slice(0, 8).forEach(function (lg) {
        var row = h('div', '', (lg.ok ? '✅ ' : '❌ ') + lg.time + ' · ' + lg.msg);
        row.style.cssText = 'font-size:12px;color:#475569;line-height:1.5;';
        c3.appendChild(row);
      });
      body.appendChild(c3);
    }
  }

  /* ==================== 注册到夏青Phone 扩展中心 ==================== */
  if (window.XQExt && typeof window.XQExt.register === 'function') {
    window.XQExt.register({
      name: '国内链接全家桶直读',
      version: EXT_VER,
      author: '夏青Phone 扩展',
      desc: '直读小红书/抖音/B站/公众号/X推文（X免开Termux看原图），AI分享卡片支持7大平台，防 MCP 冲突',
      onEnable: function (api) {
        state.api = api;
        state.store = typeof api.storage === 'function' ? api.storage('xq-cn-link-reader') : storage;
        state.active = true;
        window.__xqCnLinkActiveHandler = preProcessCallLLM;
        loadCfg();
        injectCss();
        api.addScreen(SCREEN_ID, '国内链接全家桶', renderPage, true);
        ensureOutermostWrapper();
        bindRearmClickGuard();
        setTimeout(ensureOutermostWrapper, 800);
        setTimeout(ensureOutermostWrapper, 2000);
        setTimeout(ensureOutermostWrapper, 4000);
        startCardObserver();
        setTimeout(startCardObserver, 1200);
      },
      onSettings: function (api) {
        if (api && api.go) api.go(SCREEN_ID);
        else if (state.api && state.api.go) state.api.go(SCREEN_ID);
      },
      onDisable: function () {
        state.active = false;
        stopCardObserver();
        unbindRearmClickGuard();
        closePreviewModal();
        if (window.__xqCnLinkActiveHandler === preProcessCallLLM) {
          window.__xqCnLinkActiveHandler = null;
        }
        var st = document.getElementById(STYLE_ID);
        if (st && st.parentNode) st.parentNode.removeChild(st);
        var sec = document.getElementById(SCREEN_ID);
        if (sec && sec.parentNode) sec.parentNode.removeChild(sec);
      }
    });
  }
})();