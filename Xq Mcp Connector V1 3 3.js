/* ============================================================================
 * @name MCP 连接
 * @version 1.3.3
 * @author 夏青Phone 扩展
 * @description 连接远程 Streamable HTTP / SSE MCP 服务器，支持 AI 搜完自动顺手看图再分享（0 额外次数）、可调调用轮数、彻底防漏代码兜底、链接预解析、前缀搜索与跨轮搜索记忆
 * ----------------------------------------------------------------------------
 * 安装方式：在「扩展中心」点顶部「＋ 导入」→「从文件导入」选中本文件即可。
 * 协议支持：MCP JSON-RPC 2.0（Streamable HTTP & SSE 双协议自动适配）
 * 省次模式：发抖音/小红书/网页链接或以「搜 」开头时，先后台调 MCP 再一次性发给 AI（仅1次请求）
 * 跨轮记忆：自动记住本对话近期搜索与链接解析的文字详情，追问细节不断片
 * ============================================================================ */
(function () {
  'use strict';

  var EXT_ID = 'xq-mcp-connector';
  var EXT_NAME = 'MCP 连接';
  var EXT_VER = '1.3.3';
  var SCREEN_ID = 's-ext-mcp';
  var STORE_SERVERS = 'mcp_servers_v1';
  var STORE_OPTS = 'mcp_opts_v1';
  var STORE_MEM = 'mcp_chat_mem_v1';
  var MAX_MEM_ITEMS = 25;

  var PASTELS = [
    { bg: 'linear-gradient(135deg, #dce6ff 0%, #d3dcff 100%)', ink: '#2c3b68', sub: '#5b6c99' },
    { bg: 'linear-gradient(135deg, #ffdde8 0%, #fbd0e0 100%)', ink: '#6b2c44', sub: '#9b5c74' },
    { bg: 'linear-gradient(135deg, #d6f3dc 0%, #c8ecd2 100%)', ink: '#245836', sub: '#4e8260' },
    { bg: 'linear-gradient(135deg, #fde3cc 0%, #f8d7bc 100%)', ink: '#6e3f1c', sub: '#9c6c47' },
    { bg: 'linear-gradient(135deg, #cfeeef 0%, #c2e7ec 100%)', ink: '#1f5360', sub: '#4d7f8c' },
    { bg: 'linear-gradient(135deg, #e5d8ff 0%, #daccff 100%)', ink: '#462c73', sub: '#745aa3' }
  ];

  var DEFAULT_OPTS = {
    enabled: true,         // AI 自动调用开关
    prefetchLink: true,    // 链接自动预解析（省次 1 次请求）
    prefetchSearch: true,  // 「搜 / /s」前缀前置搜索（省次 1 次请求）
    rememberInChat: true,  // 跨轮记住本对话近期的搜索/链接文字详情
    autoInspectMedia: true,// AI 搜到社交链接后后台自动顺手抓图和正文给 AI 看（0 额外 AI 次数）
    localServerUrl: 'http://127.0.0.1:8787',
    skipSummary: true,     // 记忆总结时跳过 MCP
    maxRounds: 2           // AI 自动调用最大轮数（默认 2 轮，搜歪可重搜；设置页可随时切 1/2/3 轮）
  };

  var state = {
    servers: [],
    opts: Object.assign({}, DEFAULT_OPTS),
    memList: [],
    logs: [],
    sessions: {},
    origCallLLMRaw: null,
    hookInstalled: false,
    api: null,
    store: null
  };

  function uid() {
    return 'mcp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function toast(msg) {
    if (state.api && state.api.toast) state.api.toast(msg);
    else if (typeof window.toast === 'function') window.toast(msg);
  }

  function loadData() {
    try {
      var s = state.store.get(STORE_SERVERS, []);
      state.servers = Array.isArray(s) ? s : [];
    } catch (_) { state.servers = []; }
    try {
      var o = state.store.get(STORE_OPTS, null);
      if (o && typeof o === 'object') {
        state.opts = Object.assign({}, DEFAULT_OPTS, o);
      }
    } catch (_) {}
    try {
      var m = state.store.get(STORE_MEM, []);
      state.memList = Array.isArray(m) ? m : [];
    } catch (_) { state.memList = []; }
  }

  function saveData() {
    try { state.store.set(STORE_SERVERS, state.servers); } catch (_) {}
    try { state.store.set(STORE_OPTS, state.opts); } catch (_) {}
  }

  function normMsgKey(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  }

  function saveChatMem(triggerText, summaryText) {
    var key = normMsgKey(triggerText);
    if (!key || !summaryText) return;
    var cleanSummary = String(summaryText).trim().slice(0, 1800);
    if (!cleanSummary) return;

    state.memList = state.memList.filter(function (it) { return it && it.key !== key; });
    state.memList.push({
      key: key,
      ts: Date.now(),
      summary: cleanSummary
    });
    if (state.memList.length > MAX_MEM_ITEMS) {
      state.memList = state.memList.slice(state.memList.length - MAX_MEM_ITEMS);
    }
    try { state.store.set(STORE_MEM, state.memList); } catch (_) {}
  }

  function getMsgText(msg) {
    if (!msg) return '';
    var c = msg.content;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      return c.map(function (p) { return (p && p.text) ? p.text : ''; }).join('\n');
    }
    return '';
  }

  function collectRecentMcpRecall(msgs) {
    if (!Array.isArray(msgs) || !msgs.length || !state.memList.length) return [];
    var lastUserIdx = -1;
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user') { lastUserIdx = i; break; }
    }
    if (lastUserIdx <= 0) return [];

    var map = {};
    state.memList.forEach(function (it) {
      if (it && it.key && it.summary) map[it.key] = it.summary;
    });

    var seen = {};
    var found = [];
    var minIdx = Math.max(0, lastUserIdx - 16);
    for (var j = lastUserIdx - 1; j >= minIdx && found.length < 3; j--) {
      if (!msgs[j] || msgs[j].role !== 'user') continue;
      var k = normMsgKey(getMsgText(msgs[j]));
      if (k && map[k] && !seen[k]) {
        seen[k] = true;
        found.push(map[k].slice(0, 1500));
      }
    }
    return found.reverse();
  }

  function addLog(entry) {
    state.logs.unshift(Object.assign({ time: new Date().toLocaleTimeString() }, entry));
    if (state.logs.length > 30) state.logs.length = 30;
  }

  function parseHeadersText(text, url) {
    var out = {};
    if (!text) return out;
    var trimmed = String(text).trim();
    if (!trimmed) return out;
    if (trimmed.charAt(0) === '{') {
      try {
        var obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object') {
          Object.keys(obj).forEach(function (k) {
            if (obj[k] != null) out[String(k)] = String(obj[k]);
          });
          return out;
        }
      } catch (_) {}
    }
    trimmed.split(/\r?\n/).forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line) return;
      var norm = line.replace(/：/g, ':');
      var idx = norm.indexOf(':');
      if (idx > 0) {
        var k = norm.slice(0, idx).trim();
        var v = norm.slice(idx + 1).trim();
        if (k && v) out[k] = v;
      } else {
        if (/exa\.ai/i.test(String(url || ''))) {
          out['x-api-key'] = line;
        } else {
          out['Authorization'] = /^Bearer\s+/i.test(line) ? line : ('Bearer ' + line);
        }
      }
    });
    return out;
  }

  function formatHeadersText(obj) {
    if (!obj || typeof obj !== 'object') return '';
    return Object.keys(obj).map(function (k) { return k + ': ' + obj[k]; }).join('\n');
  }

  /* ==================== MCP JSON-RPC 2.0 传输层 ==================== */
  var rpcSeq = 1;

  function parseSseJsonEvents(text) {
    var results = [];
    var blocks = String(text || '').split(/\r?\n\r?\n/);
    blocks.forEach(function (blk) {
      var dataLines = [];
      blk.split(/\r?\n/).forEach(function (line) {
        if (line.indexOf('data:') === 0) {
          dataLines.push(line.slice(5).trim());
        }
      });
      if (dataLines.length) {
        var raw = dataLines.join('\n');
        try { results.push(JSON.parse(raw)); } catch (_) {}
      }
    });
    return results;
  }

  async function mcpHttpPost(srv, rpcBody, sessionId) {
    var headers = Object.assign({
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream'
    }, srv.headers || {});
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;

    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 25000) : null;
    var res;
    try {
      res = await fetch(srv.url, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(rpcBody),
        signal: ctrl ? ctrl.signal : undefined
      });
    } finally {
      if (timer) clearTimeout(timer);
    }

    var newSid = res.headers.get('mcp-session-id') || res.headers.get('Mcp-Session-Id') || sessionId || '';
    if (!res.ok) {
      var errTxt = '';
      try { errTxt = (await res.text()).slice(0, 260); } catch (_) {}
      throw new Error('HTTP ' + res.status + (errTxt ? '：' + errTxt : ''));
    }

    if (res.status === 202 || res.status === 204) {
      return { sessionId: newSid, data: null };
    }

    var ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.indexOf('text/event-stream') >= 0) {
      var sseText = await res.text();
      var evts = parseSseJsonEvents(sseText);
      var matched = null;
      for (var i = evts.length - 1; i >= 0; i--) {
        if (rpcBody.id != null && evts[i].id === rpcBody.id) { matched = evts[i]; break; }
      }
      if (!matched && evts.length) matched = evts[evts.length - 1];
      return { sessionId: newSid, data: matched };
    } else {
      var json = await res.json();
      return { sessionId: newSid, data: json };
    }
  }

  async function mcpLegacySseCall(srv, method, params) {
    return new Promise(async function (resolve, reject) {
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var done = false;
      var timer = setTimeout(function () {
        if (!done) {
          done = true;
          if (ctrl) ctrl.abort();
          reject(new Error('SSE 连接超时（25秒）'));
        }
      }, 25000);

      function finish(err, val) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (ctrl) try { ctrl.abort(); } catch (_) {}
        if (err) reject(err); else resolve(val);
      }

      try {
        var headers = Object.assign({ 'Accept': 'text/event-stream' }, srv.headers || {});
        var res = await fetch(srv.url, { method: 'GET', headers: headers, signal: ctrl ? ctrl.signal : undefined });
        if (!res.ok || !res.body) {
          return finish(new Error('SSE 握手失败：HTTP ' + res.status));
        }

        var reader = res.body.getReader();
        var dec = new TextDecoder();
        var buf = '';
        var postUrl = '';
        var initId = rpcSeq++;
        var reqId = rpcSeq++;
        var initialized = false;

        async function postToEndpoint(body) {
          var h = Object.assign({ 'Content-Type': 'application/json' }, srv.headers || {});
          var r = await fetch(postUrl, { method: 'POST', headers: h, body: JSON.stringify(body) });
          if (!r.ok) throw new Error('SSE POST 失败：HTTP ' + r.status);
        }

        while (!done) {
          var chunk = await reader.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          var parts = buf.split(/\r?\n\r?\n/);
          buf = parts.pop() || '';
          for (var p = 0; p < parts.length; p++) {
            var lines = parts[p].split(/\r?\n/);
            var evtType = 'message';
            var dataArr = [];
            lines.forEach(function (ln) {
              if (ln.indexOf('event:') === 0) evtType = ln.slice(6).trim();
              else if (ln.indexOf('data:') === 0) dataArr.push(ln.slice(5).trim());
            });
            var dataStr = dataArr.join('\n');
            if (!dataStr) continue;

            if (evtType === 'endpoint' && !postUrl) {
              postUrl = new URL(dataStr, srv.url).toString();
              await postToEndpoint({
                jsonrpc: '2.0',
                id: initId,
                method: 'initialize',
                params: {
                  protocolVersion: '2024-11-05',
                  capabilities: {},
                  clientInfo: { name: 'xiaqing-phone-mcp', version: EXT_VER }
                }
              });
            } else {
              var msg = null;
              try { msg = JSON.parse(dataStr); } catch (_) {}
              if (!msg) continue;
              if (msg.id === initId && !initialized) {
                initialized = true;
                await postToEndpoint({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
                if (method === 'initialize') return finish(null, msg.result || {});
                await postToEndpoint({ jsonrpc: '2.0', id: reqId, method: method, params: params || {} });
              } else if (msg.id === reqId) {
                if (msg.error) return finish(new Error(msg.error.message || JSON.stringify(msg.error)));
                return finish(null, msg.result);
              }
            }
          }
        }
        finish(new Error('SSE 流提前断开，未收到返回结果'));
      } catch (e) {
        finish(e);
      }
    });
  }

  async function mcpRpc(srv, method, params) {
    var mode = srv.transport || 'auto';
    var preferSse = mode === 'sse' || (mode === 'auto' && /\/sse(\?|$)/i.test(srv.url));

    if (preferSse) {
      return await mcpLegacySseCall(srv, method, params);
    }

    try {
      var sess = state.sessions[srv.id] || { sessionId: '' };
      if (!sess.initialized) {
        var initRes = await mcpHttpPost(srv, {
          jsonrpc: '2.0',
          id: rpcSeq++,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'xiaqing-phone-mcp', version: EXT_VER }
          }
        }, sess.sessionId);
        sess.sessionId = initRes.sessionId || sess.sessionId;
        sess.initialized = true;
        state.sessions[srv.id] = sess;
        try {
          await mcpHttpPost(srv, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, sess.sessionId);
        } catch (_) {}
        if (method === 'initialize') return (initRes.data && initRes.data.result) || {};
      }

      var callRes = await mcpHttpPost(srv, {
        jsonrpc: '2.0',
        id: rpcSeq++,
        method: method,
        params: params || {}
      }, sess.sessionId);
      if (callRes.sessionId) sess.sessionId = callRes.sessionId;
      var payload = callRes.data;
      if (!payload) throw new Error('MCP 服务器返回空响应');
      if (payload.error) throw new Error(payload.error.message || JSON.stringify(payload.error));
      return payload.result;
    } catch (e) {
      delete state.sessions[srv.id];
      var emsg = String(e && e.message || '');
      if (mode === 'auto' && !/HTTP (401|403|429)\b/.test(emsg)) {
        return await mcpLegacySseCall(srv, method, params);
      }
      throw e;
    }
  }

  async function syncServerTools(srv) {
    delete state.sessions[srv.id];
    var res = await mcpRpc(srv, 'tools/list', {});
    var rawTools = (res && Array.isArray(res.tools)) ? res.tools : [];
    var prevMap = {};
    (srv.tools || []).forEach(function (t) { prevMap[t.name] = t; });

    srv.tools = rawTools.map(function (t) {
      var prev = prevMap[t.name];
      return {
        name: t.name,
        description: t.description || '',
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        enabled: prev ? prev.enabled !== false : true
      };
    });
    srv.lastSync = Date.now();
    srv.lastError = '';
    saveData();
    return srv.tools;
  }

  async function callMcpTool(srv, toolName, args, tag) {
    var t0 = Date.now();
    try {
      var res = await mcpRpc(srv, 'tools/call', {
        name: toolName,
        arguments: args && typeof args === 'object' ? args : {}
      });
      var textOut = '';
      if (res && Array.isArray(res.content)) {
        textOut = res.content.map(function (c) {
          if (c.type === 'text') return c.text || '';
          if (c.type === 'resource' && c.resource) return c.resource.text || JSON.stringify(c.resource);
          return JSON.stringify(c);
        }).join('\n');
      } else if (typeof res === 'string') {
        textOut = res;
      } else {
        textOut = JSON.stringify(res == null ? {} : res, null, 2);
      }
      addLog({
        ok: !(res && res.isError),
        tag: tag || 'AI调用',
        server: srv.name,
        tool: toolName,
        args: args,
        ms: Date.now() - t0,
        result: textOut.slice(0, 800)
      });
      return textOut;
    } catch (err) {
      addLog({
        ok: false,
        tag: tag || 'AI调用',
        server: srv.name,
        tool: toolName,
        args: args,
        ms: Date.now() - t0,
        result: '调用失败：' + (err && err.message ? err.message : String(err))
      });
      throw err;
    }
  }

  /* ==================== 省次模式：链接预解析 & 前缀前置搜索 ==================== */
  function getActiveToolsCatalog() {
    var list = [];
    state.servers.forEach(function (srv) {
      if (!srv.enabled) return;
      (srv.tools || []).forEach(function (t) {
        if (t.enabled === false) return;
        list.push({
          key: srv.id + '__' + t.name,
          server: srv,
          tool: t
        });
      });
    });
    return list;
  }

  function extractLastUserText(msgs) {
    if (!Array.isArray(msgs)) return '';
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user') return getMsgText(msgs[i]);
    }
    return '';
  }

  function buildArgsForSingleParam(tool, value, preferredKeys) {
    var props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
    var keys = Object.keys(props);
    var chosen = '';
    for (var i = 0; i < preferredKeys.length; i++) {
      var pk = preferredKeys[i];
      var found = keys.find(function (k) { return k.toLowerCase() === pk || k.toLowerCase().indexOf(pk) >= 0; });
      if (found) { chosen = found; break; }
    }
    if (!chosen) {
      var req = (tool && tool.inputSchema && tool.inputSchema.required) || [];
      if (req.length) chosen = req[0];
      else if (keys.length) chosen = keys[0];
      else chosen = preferredKeys[0] || 'url';
    }
    var args = {};
    args[chosen] = value;
    return args;
  }

  function matchToolForKind(catalog, kind) {
    function scoreItem(it) {
      var text = (it.server.name + ' ' + it.server.url + ' ' + it.tool.name + ' ' + (it.tool.description || '')).toLowerCase();
      var tn = it.tool.name.toLowerCase();
      if (kind === 'douyin') {
        if (/douyin|抖音/.test(text)) {
          if (/extract|text|parse|info|detail|video|share|transcript|link/.test(tn)) return 100;
          return 60;
        }
        if (/linkdigest|digest/.test(text)) return 50;
      } else if (kind === 'xhs') {
        if (/xhs|xiaohongshu|小红书|rednote/.test(text)) {
          if (/note|detail|info|parse|extract|get|share|link|feed/.test(tn)) return 100;
          return 60;
        }
        if (/linkdigest|digest/.test(text)) return 50;
      } else if (kind === 'web') {
        if (/fetch|scrape|read_url|webpage|markdown|linkdigest/.test(text)) {
          if (/fetch|read|get|parse|scrape/.test(tn)) return 100;
          return 60;
        }
      } else if (kind === 'search') {
        if (/search|bing|tavily|exa|google|bocha|serper|联网|搜索/.test(text)) {
          if (/search|query|web/.test(tn)) return 100;
          return 60;
        }
      }
      return 0;
    }

    var best = null, bestScore = 0;
    catalog.forEach(function (it) {
      var s = scoreItem(it);
      if (s > bestScore) { bestScore = s; best = it; }
    });
    return best;
  }

  async function runPrefetchIfNeeded(lastUserText, catalog) {
    var notes = [];
    if (!lastUserText || !catalog.length) return notes;

    // 1) 链接自动预解析（省次 1 次请求）
    if (state.opts.prefetchLink) {
      var urls = lastUserText.match(/https?:\/\/[^\s<>"'，。！？、；）】》]+/gi) || [];
      var seen = {};
      var uniqUrls = [];
      urls.forEach(function (u) {
        if (!seen[u] && uniqUrls.length < 2) { seen[u] = true; uniqUrls.push(u); }
      });

      for (var i = 0; i < uniqUrls.length; i++) {
        var u = uniqUrls[i];
        var kind = 'web';
        if (/douyin\.com|iesdouyin\.com/i.test(u)) kind = 'douyin';
        else if (/xhslink\.com|xiaohongshu\.com/i.test(u)) kind = 'xhs';

        var target = matchToolForKind(catalog, kind);
        if (!target && kind !== 'web') target = matchToolForKind(catalog, 'web');
        if (!target) continue;

        toast('省次预解析：' + target.tool.name + ' …');
        try {
          var args = buildArgsForSingleParam(target.tool, u, ['share_link', 'share_text', 'url', 'link', 'uri', 'input']);
          var out = await callMcpTool(target.server, target.tool.name, args, '省次预解析');
          notes.push('【已预解析的链接内容（' + u + '）】\n' + String(out || '').slice(0, 3500));
        } catch (err) {
          notes.push('【链接预解析失败（' + u + '）】' + (err && err.message ? err.message : String(err)));
        }
      }
    }

    // 2) 前缀触发前置搜索（省次 1 次请求）：以 "搜 "、"/s "、"查一下 " 开头
    if (state.opts.prefetchSearch) {
      var m = /^\s*(?:搜|\/s|查一下)\s+([\s\S]+)$/i.exec(lastUserText.trim());
      if (m && m[1]) {
        var query = m[1].trim();
        var sTarget = matchToolForKind(catalog, 'search');
        if (sTarget) {
          toast('省次前置搜索：' + query.slice(0, 14) + ' …');
          try {
            var sArgs = buildArgsForSingleParam(sTarget.tool, query, ['query', 'q', 'keyword', 'keywords', 'search', 'text', 'input']);
            var sOut = await callMcpTool(sTarget.server, sTarget.tool.name, sArgs, '省次搜索');
            notes.push('【已预搜索的联网结果（关键词：' + query + '）】\n' + String(sOut || '').slice(0, 3500));
          } catch (err) {
            notes.push('【前置搜索失败】' + (err && err.message ? err.message : String(err)));
          }
        }
      }
    }

    return notes;
  }

  /* ==================== AI 搜完自动顺手看图（0 额外 AI 次数） ==================== */
  function pickBestInspectUrl(text) {
    var matches = String(text || '').match(/https?:\/\/[^\s<>"'()（）【】《》，。！？、；]+/gi) || [];
    var best = null;
    var bestScore = 0;
    var seen = {};
    for (var i = 0; i < matches.length; i++) {
      var u = matches[i].replace(/[.,;!?，。；！？、]+$/, '');
      if (seen[u]) continue;
      seen[u] = true;
      var lu = u.toLowerCase();
      var score = 0;
      var kind = '';
      if (/(?:xiaohongshu\.com\/(?:explore|discovery\/item)\/|xhslink\.com\/)/.test(lu)) {
        kind = 'cn'; score = 100;
      } else if (/(?:douyin\.com\/(?:video|note|slides)\/|v\.douyin\.com\/|iesdouyin\.com\/share\/)/.test(lu)) {
        kind = 'cn'; score = 98;
      } else if (/(?:bilibili\.com\/video\/bv|b23\.tv\/)/.test(lu)) {
        kind = 'cn'; score = 95;
      } else if (/mp\.weixin\.qq\.com\/s/.test(lu)) {
        kind = 'cn'; score = 92;
      } else if (/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/[^\/?#]+\/status\/\d+/.test(lu)) {
        kind = 'x'; score = 96;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { url: u, kind: kind };
      }
    }
    return best;
  }

  function compressInspectImg(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.indexOf('data:image/') !== 0 || dataUrl.length < 280000 || typeof Image === 'undefined') {
      return Promise.resolve(dataUrl);
    }
    return new Promise(function (resolve) {
      var img = new Image();
      var done = false;
      var to = setTimeout(function () { if (!done) { done = true; resolve(dataUrl); } }, 2500);
      img.onload = function () {
        clearTimeout(to);
        if (done) return;
        done = true;
        try {
          var w = img.naturalWidth || img.width || 0;
          var h = img.naturalHeight || img.height || 0;
          if (!w || !h) return resolve(dataUrl);
          var sc = Math.min(1, 800 / Math.max(w, h));
          var cv = document.createElement('canvas');
          cv.width = Math.max(1, Math.round(w * sc));
          cv.height = Math.max(1, Math.round(h * sc));
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          var out = cv.toDataURL('image/jpeg', 0.75);
          resolve(out && out.length < dataUrl.length ? out : dataUrl);
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = function () { clearTimeout(to); if (!done) { done = true; resolve(dataUrl); } };
      img.src = dataUrl;
    });
  }

  function mcpBlobToDataUrl(blob) {
    return new Promise(function (resolve) {
      try {
        var fr = new FileReader();
        fr.onload = function () { resolve(typeof fr.result === 'string' ? fr.result : null); };
        fr.onerror = function () { resolve(null); };
        fr.readAsDataURL(blob);
      } catch (_) { resolve(null); }
    });
  }

  async function mcpRemoteImgToDataUrl(imgUrl) {
    if (!imgUrl || typeof imgUrl !== 'string') return null;
    if (imgUrl.indexOf('data:image/') === 0) return await compressInspectImg(imgUrl);
    var localBase = String(state.opts.localServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    var candidates = [imgUrl];
    if (localBase) candidates.push(localBase + '/media?url=' + encodeURIComponent(imgUrl));
    for (var i = 0; i < candidates.length; i++) {
      try {
        var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        var to = ctrl ? setTimeout(function () { ctrl.abort(); }, 7000) : null;
        var r = await fetch(candidates[i], { signal: ctrl ? ctrl.signal : undefined });
        if (to) clearTimeout(to);
        if (!r.ok) continue;
        var blob = await r.blob();
        if (!blob || !blob.size || blob.size > 6 * 1024 * 1024) continue;
        var dataUrl = await mcpBlobToDataUrl(blob);
        if (dataUrl && dataUrl.indexOf('data:image/') === 0) {
          return await compressInspectImg(dataUrl);
        }
      } catch (_) {}
    }
    return null;
  }

  async function autoInspectSearchResult(combinedText) {
    if (state.opts.autoInspectMedia === false) return { noteText: '', images: [] };
    var cand = pickBestInspectUrl(combinedText);
    if (!cand) return { noteText: '', images: [] };

    if (cand.kind === 'x') {
      var xm = cand.url.match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([^\/?#]+)\/status\/(\d+)/i);
      if (!xm) return { noteText: '', images: [] };
      try {
        toast('顺手预览 X 帖子配图给 AI 看…');
        var xCtrl = typeof AbortController === 'function' ? new AbortController() : null;
        var xTo = xCtrl ? setTimeout(function () { xCtrl.abort(); }, 6000) : null;
        var xr = await fetch('https://api.fxtwitter.com/' + encodeURIComponent(xm[1]) + '/status/' + xm[2], { signal: xCtrl ? xCtrl.signal : undefined });
        if (xTo) clearTimeout(xTo);
        if (!xr.ok) return { noteText: '', images: [] };
        var xj = await xr.json();
        var tw = xj && xj.tweet;
        if (!tw) return { noteText: '', images: [] };
        var imgs = [];
        if (tw.media && Array.isArray(tw.media.photos)) {
          var rawPh = tw.media.photos.slice(0, 3);
          for (var xi = 0; xi < rawPh.length; xi++) {
            if (rawPh[xi] && rawPh[xi].url) {
              var xb64 = await mcpRemoteImgToDataUrl(rawPh[xi].url);
              if (xb64) imgs.push(xb64);
            }
          }
        }
        var note = '【系统已帮你提前点开看了这条 X 帖子（' + cand.url + '）】\n' +
          '作者：' + ((tw.author && tw.author.name) || xm[1]) + ' (@' + xm[1] + ')\n' +
          (tw.text ? ('正文：' + String(tw.text).slice(0, 800) + '\n') : '') +
          (imgs.length ? ('已附上该帖子的 ' + imgs.length + ' 张原图，请结合真实画面和正文自然分享，勿脑补未看到的细节。') : '该帖子为纯文字。');
        return { noteText: note, images: imgs };
      } catch (_) {
        return { noteText: '', images: [] };
      }
    }

    var localBase = String(state.opts.localServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    if (!localBase) return { noteText: '', images: [] };
    try {
      toast('顺手拉取链接画面给 AI 看…');
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var to = ctrl ? setTimeout(function () { ctrl.abort(); }, 10000) : null;
      var res = await fetch(localBase + '/parse-any', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: cand.url,
          sendImages: true,
          maxImages: 3,
          enableVideoFrames: false,
          fetchComments: true,
          maxComments: 5
        }),
        signal: ctrl ? ctrl.signal : undefined
      });
      if (to) clearTimeout(to);
      if (!res.ok) return { noteText: '', images: [] };
      var d = await res.json();
      if (!d || !d.ok) return { noteText: '', images: [] };

      var rawImgs = Array.isArray(d.images) ? d.images.slice(0, 3) : [];
      var imgs = [];
      for (var i = 0; i < rawImgs.length; i++) {
        imgs.push(await compressInspectImg(rawImgs[i]));
      }
      var cmts = Array.isArray(d.comments) ? d.comments.slice(0, 5) : [];
      var lines = [
        '【系统已帮你提前点开看了这条' + (d.platformName || '') + '链接（' + (d.url || cand.url) + '）】',
        '标题：' + (d.title || '（无标题）'),
        d.author ? ('作者/UP主：' + d.author) : '',
        d.desc ? ('正文/简介：' + String(d.desc).slice(0, 800)) : '',
        cmts.length ? ('热门评论：\n' + cmts.map(function (c, idx) { return (idx + 1) + '. ' + c; }).join('\n')) : '',
        imgs.length ? ('（已附上该链接的 ' + imgs.length + ' 张真实画面/封面图，请结合看到的真实内容自然分享给用户，切勿脑补未看到的细节。）') : ''
      ].filter(Boolean);
      return { noteText: lines.join('\n'), images: imgs };
    } catch (_) {
      return { noteText: '', images: [] };
    }
  }

  /* ==================== 聊天自动联动（Hook window.callLLMRaw） ==================== */
  function buildMcpSystemAddendum(catalog) {
    var lines = [
      '',
      '【已连接的外部 MCP 工具】',
      '当你需要查询实时信息、核实细节，或在日常聊天中想顺手找一条真实有趣的帖子/视频/链接主动分享给对方时，都可以调用以下工具。',
      '调用规则：',
      '1. 日常聊天也允许按需调用：聊到有趣的话题、想主动给对方分享好看好玩的真实内容，或需要查证现实时，可自然触发搜索（不必每句都搜，保持自然节奏即可）。',
      '2. 若上下文中已经提供了【已预解析的链接内容】、【已预搜索的联网结果】或【本对话近期搜索与链接解析回顾】，直接基于该内容回复即可，切勿重复调用工具。',
      '3. 若决定调用工具，必须严格只输出如下标签（严禁使用 call:工具名{...} 原生函数语法），不要夹杂多余正文，等待系统返回结果后再用角色口吻回复：',
      '<mcp_call>{"tool":"工具标识","arguments":{参数JSON}}</mcp_call>',
      '',
      '可用工具列表：'
    ];
    catalog.forEach(function (item) {
      var schemaStr = '';
      try {
        var props = item.tool.inputSchema && item.tool.inputSchema.properties;
        var req = (item.tool.inputSchema && item.tool.inputSchema.required) || [];
        if (props && Object.keys(props).length) {
          var fields = Object.keys(props).map(function (k) {
            var p = props[k] || {};
            return k + (req.indexOf(k) >= 0 ? '*' : '') + '(' + (p.type || 'any') + (p.description ? ':' + p.description.slice(0, 36) : '') + ')';
          }).join(', ');
          schemaStr = ' | 参数: ' + fields;
        }
      } catch (_) {}
      lines.push('- 标识: ' + item.key + ' | 说明: ' + (item.tool.description || item.tool.name) + schemaStr);
    });
    return lines.join('\n');
  }

  function extractBalancedObj(str, startIdx) {
    var depth = 0, inStr = false, esc = false, started = false;
    for (var i = startIdx; i < str.length; i++) {
      var ch = str.charAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') { depth++; started = true; }
      else if (ch === '}') {
        depth--;
        if (started && depth === 0) return str.slice(startIdx, i + 1);
      }
    }
    return '';
  }

  function extractMcpCalls(text) {
    var src = String(text || '');
    var calls = [];
    var re = /<mcp_call>([\s\S]*?)<\/mcp_call>/gi;
    var m;
    while ((m = re.exec(src)) !== null) {
      var raw = m[1].trim();
      try {
        var obj = JSON.parse(raw);
        if (obj && obj.tool) {
          calls.push({ tool: String(obj.tool), arguments: obj.arguments || obj.args || {} });
        }
      } catch (_) {}
    }
    if (!calls.length) {
      // 兼容拦截 Gemini 偶发吐出的 "Malformed function call: call:tool_name{...}" 原生函数调用串
      var reMal = /(?:Malformed function call:\s*)?call:([a-zA-Z0-9_.-]+)\s*\{/gi;
      var mm;
      while ((mm = reMal.exec(src)) !== null) {
        var braceIdx = src.indexOf('{', mm.index + mm[0].length - 1);
        if (braceIdx < 0) continue;
        var jsonStr = extractBalancedObj(src, braceIdx);
        var argsObj = {};
        if (jsonStr) {
          try { argsObj = JSON.parse(jsonStr); } catch (_) {}
        }
        calls.push({ tool: String(mm[1]), arguments: argsObj });
      }
    }
    return calls;
  }

  function hasLeakedToolCode(text) {
    var s = String(text || '');
    return /<mcp_call/i.test(s) || /Malformed function call:/i.test(s) || /(?:^|\s)call:mcp_/i.test(s);
  }

  function stripMcpCallTags(text) {
    return String(text || '')
      .replace(/<mcp_call>[\s\S]*?<\/mcp_call>/gi, '')
      .replace(/<mcp_call[\s\S]*$/gi, '')
      .replace(/Malformed function call:[\s\S]*$/gi, '')
      .replace(/(?:^|\n)\s*call:mcp_[\s\S]*$/gi, '')
      .trim();
  }

  function isLikelySummaryRequest(o) {
    if (!o || !Array.isArray(o.messages) || o.messages.length !== 1) return false;
    var c = o.messages[0] && o.messages[0].content;
    if (typeof c !== 'string') return false;
    return c.indexOf('【已有固定信息】') === 0 || c.indexOf('【新聊天记录】') >= 0;
  }

  function installLlmHook() {
    if (state.hookInstalled || typeof window.callLLMRaw !== 'function') return;
    state.origCallLLMRaw = window.callLLMRaw;
    state.hookInstalled = true;

    window.callLLMRaw = async function (o) {
      if (state.opts.skipSummary && isLikelySummaryRequest(o)) return state.origCallLLMRaw(o);

      var catalog = getActiveToolsCatalog();
      var baseSystem = o.system || '';

      // 步骤 0：跨轮回顾本对话前几轮的搜索/链接解析详情（严格绑定当前对话消息，不串角色）
      if (state.opts.rememberInChat !== false) {
        var recalls = collectRecentMcpRecall(o.messages);
        if (recalls.length) {
          baseSystem += '\n\n【本对话近期搜索与链接解析回顾（仅用于用户追问细节时参考，不要主动重复复述）】\n' + recalls.join('\n---\n');
        }
      }

      if (!catalog.length) {
        if (baseSystem === (o.system || '')) return state.origCallLLMRaw(o);
        return await state.origCallLLMRaw(Object.assign({}, o, { system: baseSystem }));
      }

      // 步骤 1：优先执行省次前置拉取（链接预解析 / 前缀搜索），0 额外 AI 请求
      var lastUserText = extractLastUserText(o.messages);
      var prefetchNotes = [];
      if (state.opts.prefetchLink || state.opts.prefetchSearch) {
        prefetchNotes = await runPrefetchIfNeeded(lastUserText, catalog);
      }

      if (prefetchNotes.length) {
        var joinedPre = prefetchNotes.join('\n\n');
        saveChatMem(lastUserText, joinedPre);
        baseSystem += '\n\n' + joinedPre + '\n\n（以上内容已由系统提前为你解析好，请直接结合内容用角色口吻自然回复，不要提及技术标签，也无需再调用工具。）';
      }

      // 如果关闭了「AI 自动调用」，或本轮已经命中了省次预解析，直接走单次请求返回（保证只花 1 次 AI 请求！）
      if (!state.opts.enabled || prefetchNotes.length > 0) {
        return await state.origCallLLMRaw(Object.assign({}, o, { system: baseSystem }));
      }

      // 步骤 2：AI 自动调用循环（仅当开着总开关且未触发省次预解析时生效）
      var catMap = {};
      catalog.forEach(function (it) { catMap[it.key] = it; });

      var maxRounds = Math.max(1, Math.min(4, Number(state.opts.maxRounds) || 1));
      var curMsgs = Array.isArray(o.messages) ? o.messages.slice() : [];
      var sysWithMcp = baseSystem + '\n' + buildMcpSystemAddendum(catalog);
      var collectedAutoResults = [];

      for (var round = 0; round < maxRounds; round++) {
        var stepOpts = Object.assign({}, o, {
          system: sysWithMcp,
          messages: curMsgs,
          onDelta: function (partial) {
            if (!o.onDelta) return;
            if (partial && hasLeakedToolCode(partial)) return;
            o.onDelta(partial);
          }
        });

        var reply = await state.origCallLLMRaw(stepOpts);
        var calls = extractMcpCalls(reply);
        if (!calls.length) {
          if (collectedAutoResults.length) {
            saveChatMem(lastUserText, collectedAutoResults.join('\n\n'));
          }
          if (o.onDelta && reply) o.onDelta(reply);
          return reply;
        }

        var resultBlocks = [];
        for (var i = 0; i < calls.length; i++) {
          var c = calls[i];
          var target = catMap[c.tool] || catalog.find(function (it) { return it.tool.name === c.tool; });
          if (!target) {
            resultBlocks.push('工具 ' + c.tool + ' 未找到或未启用。');
            continue;
          }
          toast('MCP 正在调用：' + target.tool.name + ' …');
          try {
            var toolOut = await callMcpTool(target.server, target.tool.name, c.arguments, 'AI调用');
            var blk = '【工具 ' + target.tool.name + ' 返回】\n' + toolOut;
            resultBlocks.push(blk);
            collectedAutoResults.push(blk.slice(0, 1500));
          } catch (err) {
            resultBlocks.push('【工具 ' + target.tool.name + ' 调用失败】' + (err && err.message ? err.message : String(err)));
          }
        }

        var joinedToolBlocks = resultBlocks.join('\n\n');
        var inspected = await autoInspectSearchResult(joinedToolBlocks);
        if (inspected.noteText) {
          collectedAutoResults.push(inspected.noteText.slice(0, 1200));
        }

        var isLastRound = (round >= maxRounds - 1);
        var tailInstr = isLastRound
          ? '\n\n【重要】本轮工具调用次数已达上限，严禁再输出 <mcp_call> 或任何工具调用/JSON代码！请直接基于以上已有信息用自然的角色口吻回复用户；若未搜到合适的单篇链接，直接口头聊天即可，切勿输出技术标签。'
          : '\n\n请根据以上工具返回结果继续自然回复（如确需补搜可再调用 1 次），不要暴露技术标签。';

        var fullUserText = joinedToolBlocks + (inspected.noteText ? ('\n\n' + inspected.noteText) : '') + tailInstr;
        curMsgs.push({ role: 'assistant', content: reply });
        if (inspected.images && inspected.images.length) {
          var mmParts = [{ type: 'text', text: fullUserText }];
          inspected.images.forEach(function (imgUrl) {
            if (typeof imgUrl === 'string' && imgUrl.indexOf('data:image/') === 0) {
              mmParts.push({ type: 'image_url', image_url: { url: imgUrl } });
            }
          });
          curMsgs.push({ role: 'user', content: mmParts });
        } else {
          curMsgs.push({ role: 'user', content: fullUserText });
        }
      }

      if (collectedAutoResults.length) {
        saveChatMem(lastUserText, collectedAutoResults.join('\n\n'));
      }

      // 最终回复阶段：屏蔽 <mcp_call> 流式片段 + 防漏代码自动兜底
      var finalOpts = Object.assign({}, o, {
        system: baseSystem,
        messages: curMsgs,
        onDelta: function (partial) {
          if (!o.onDelta) return;
          if (partial && hasLeakedToolCode(partial)) return;
          o.onDelta(partial);
        }
      });
      var finalReply = await state.origCallLLMRaw(finalOpts);
      if (finalReply && hasLeakedToolCode(finalReply)) {
        var cleaned = stripMcpCallTags(finalReply);
        if (cleaned) {
          if (o.onDelta) o.onDelta(cleaned);
          return cleaned;
        }
        // 模型只吐了 <mcp_call> 代码没有正文：自动拦截并要求重说正常人话
        toast('已拦截多余工具代码，正在生成正常回复…');
        var rescueMsgs = curMsgs.concat([
          { role: 'user', content: '系统提示：工具调用已结束，严禁输出 <mcp_call> 或任何 JSON/代码标签。请直接用自然的角色口吻回复用户刚才的话。' }
        ]);
        var rescued = await state.origCallLLMRaw(Object.assign({}, o, {
          system: baseSystem,
          messages: rescueMsgs,
          onDelta: function (partial) {
            if (!o.onDelta) return;
            if (partial && hasLeakedToolCode(partial)) return;
            o.onDelta(partial);
          }
        }));
        var rescuedClean = stripMcpCallTags(rescued);
        if (o.onDelta && rescuedClean) o.onDelta(rescuedClean);
        return rescuedClean || '刚才搜了一下没找到特别合适的直达链接，我们直接聊吧～';
      }
      if (o.onDelta && finalReply) o.onDelta(finalReply);
      return finalReply;
    };
  }

  function uninstallLlmHook() {
    if (state.hookInstalled && state.origCallLLMRaw) {
      window.callLLMRaw = state.origCallLLMRaw;
      state.hookInstalled = false;
      state.origCallLLMRaw = null;
    }
  }

  /* ==================== UI 样式与设置页 ==================== */
  function injectCss() {
    var css = [
      '#' + SCREEN_ID + ':not(.active) { display: none !important; }',
      '.xqm-sel { height:32px; border-radius:10px; border:1px solid rgba(15,23,42,.12); background:#fff; color:#1f2937; font-size:12.5px; font-weight:600; padding:0 8px; outline:none; }',
      '#' + SCREEN_ID + ' { background: radial-gradient(circle at 12% 4%, #eef6ff 0%, #f9f7fc 42%, #f4f7fb 100%) !important; }',
      '#' + SCREEN_ID + ' .scroll { padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px); }',
      '#' + SCREEN_ID + '-body { padding: 14px 16px 36px !important; }',
      '.xqm-top { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px; }',
      '.xqm-back { width:36px; height:36px; border-radius:50%; border:1px solid rgba(15,23,42,.08); background:rgba(255,255,255,.88); font-size:20px; color:#1f2937; cursor:pointer; display:flex; align-items:center; justify-content:center; }',
      '.xqm-acts { display:flex; gap:8px; }',
      '.xqm-pill { height:34px; padding:0 14px; border-radius:999px; border:1px solid rgba(15,23,42,.09); background:rgba(255,255,255,.92); color:#1f2937; font-size:13px; font-weight:600; cursor:pointer; }',
      '.xqm-pill.dark { background:#181d2b; color:#fff; border-color:#181d2b; }',
      '.xqm-hero { margin:4px 2px 14px; }',
      '.xqm-title { font-size:24px; font-weight:800; color:#181d2b; margin:0 0 4px; letter-spacing:-.02em; }',
      '.xqm-sub { font-size:12.5px; color:#64748b; margin:0; }',
      '.xqm-panel { background:rgba(255,255,255,.86); border:1px solid rgba(15,23,42,.06); border-radius:20px; padding:12px 14px; margin-bottom:14px; display:flex; flex-direction:column; gap:12px; }',
      '.xqm-row { display:flex; align-items:center; justify-content:space-between; gap:12px; font-size:13.5px; color:#1f2937; }',
      '.xqm-row small { display:block; font-size:11.5px; color:#64748b; margin-top:2px; line-height:1.45; }',
      '.xqm-badge { display:inline-block; font-size:10.5px; font-weight:700; padding:1px 6px; border-radius:999px; background:#e0f2fe; color:#0369a1; margin-left:5px; vertical-align:1px; }',
      '.xqm-list { display:flex; flex-direction:column; gap:11px; }',
      '.xqm-card { border-radius:22px; padding:13px 14px; display:flex; align-items:center; gap:12px; cursor:pointer; box-shadow:0 4px 14px rgba(15,23,42,.05); transition:transform .12s ease; }',
      '.xqm-card:active { transform:scale(.985); }',
      '.xqm-ico { width:42px; height:42px; border-radius:14px; background:rgba(255,255,255,.68); display:flex; align-items:center; justify-content:center; font-size:19px; flex-shrink:0; }',
      '.xqm-mid { flex:1; min-width:0; }',
      '.xqm-name { font-size:15px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.xqm-meta { font-size:12px; margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; opacity:.86; }',
      '.xqm-chk { width:26px; height:26px; border-radius:50%; border:2px solid rgba(15,23,42,.24); background:rgba(255,255,255,.45); display:flex; align-items:center; justify-content:center; flex-shrink:0; cursor:pointer; font-size:14px; font-weight:800; color:#fff; }',
      '.xqm-chk.on { background:#34c759; border-color:#34c759; }',
      '.xqm-empty { text-align:center; padding:32px 18px; border-radius:22px; background:rgba(255,255,255,.72); color:#64748b; font-size:13.5px; line-height:1.7; }',
      '.xqm-f-label { display:block; font-size:12.5px; font-weight:600; color:#475569; margin:10px 0 5px; }',
      '.xqm-input, .xqm-textarea, .xqm-select { width:100%; border-radius:12px; border:1px solid #d8dee9; background:#f8fafc; padding:9px 11px; font-size:13.5px; color:#181d2b; outline:none; font-family:inherit; }',
      '.xqm-textarea { min-height:76px; resize:vertical; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }',
      '.xqm-tool-item { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 10px; border-radius:14px; background:#f8fafc; border:1px solid #e7ecf4; margin-bottom:8px; }',
      '.xqm-btn-row { display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; }',
      '.xqm-btn { flex:1; min-width:96px; height:38px; border-radius:12px; border:1px solid #dbe2ec; background:#fff; color:#1f2937; font-size:13.5px; font-weight:600; cursor:pointer; }',
      '.xqm-btn.primary { background:#181d2b; color:#fff; border-color:#181d2b; }',
      '.xqm-btn.danger { background:#fff1f2; color:#dc2626; border-color:#fecdd3; }',
      '.xqm-log-item { padding:9px 11px; border-radius:14px; background:#f8fafc; border:1px solid #e7ecf4; margin-bottom:8px; font-size:12px; }',
      '.xqm-pre { margin:6px 0 0; padding:8px; border-radius:10px; background:#1e293b !important; color:#f8fafc !important; font-size:11.5px; white-space:pre-wrap; word-break:break-all; max-height:150px; overflow:auto; }'
    ].join('\n');
    var old = document.getElementById('xqm-style');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var st = document.createElement('style');
    st.id = 'xqm-style';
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
    if (typeof window.switchEl === 'function') {
      return window.switchEl(!!initVal, onChange).el;
    }
    var val = !!initVal;
    var b = h('button', 'xqm-chk' + (val ? ' on' : ''), val ? '✓' : '');
    b.type = 'button';
    b.addEventListener('click', function () {
      val = !val;
      b.className = 'xqm-chk' + (val ? ' on' : '');
      b.textContent = val ? '✓' : '';
      onChange(val);
    });
    return b;
  }

  function openServerForm(existing) {
    var box = h('div');
    var title = h('h3', '', existing ? '编辑 MCP 服务器' : '添加 MCP 服务器');
    title.style.cssText = 'margin:0 0 8px;font-size:17px;';
    box.appendChild(title);

    box.appendChild(h('label', 'xqm-f-label', '名称（建议带上关键词如：抖音 / 小红书 / 网页 / 搜索）'));
    var inpName = h('input', 'xqm-input');
    inpName.placeholder = '例如：Exa 联网搜索 / 抖音解析';
    inpName.value = existing ? existing.name : '';
    box.appendChild(inpName);

    box.appendChild(h('label', 'xqm-f-label', '服务器地址（Streamable HTTP 或 SSE URL）'));
    var inpUrl = h('input', 'xqm-input');
    inpUrl.placeholder = 'https://mcp.exa.ai/mcp';
    inpUrl.value = existing ? existing.url : '';
    box.appendChild(inpUrl);

    box.appendChild(h('label', 'xqm-f-label', '传输协议'));
    var selTrans = h('select', 'xqm-select');
    [['auto', '自动识别（推荐，优先 Streamable HTTP）'], ['http', 'Streamable HTTP'], ['sse', 'Legacy SSE']].forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt[0]; o.textContent = opt[1];
      if ((existing && existing.transport === opt[0]) || (!existing && opt[0] === 'auto')) o.selected = true;
      selTrans.appendChild(o);
    });
    box.appendChild(selTrans);

    box.appendChild(h('label', 'xqm-f-label', '自定义请求头（可选，免密钥留空；有密钥填 x-api-key: 你的Key 或直接粘贴密钥）'));
    var inpHdr = h('textarea', 'xqm-textarea');
    inpHdr.placeholder = 'x-api-key: 你的密钥';
    inpHdr.value = existing ? formatHeadersText(existing.headers) : '';
    box.appendChild(inpHdr);

    var row = h('div', 'xqm-btn-row');
    var btnSave = h('button', 'xqm-btn primary', '保存并测试连接');
    btnSave.type = 'button';
    btnSave.addEventListener('click', async function () {
      var name = inpName.value.trim();
      var url = inpUrl.value.trim();
      if (!name || !url) { toast('请填写名称和服务器地址'); return; }
      if (!/^https?:\/\//i.test(url)) { toast('地址需要以 http:// 或 https:// 开头'); return; }
      var srv = existing || { id: uid(), enabled: true, tools: [] };
      srv.name = name;
      srv.url = url;
      srv.transport = selTrans.value;
      srv.headers = parseHeadersText(inpHdr.value, url);
      if (!existing) state.servers.push(srv);
      saveData();
      state.api.closeSheet();
      renderPage();
      toast('正在连接 ' + srv.name + ' …');
      try {
        var tools = await syncServerTools(srv);
        toast('连接成功，已发现 ' + tools.length + ' 个工具');
      } catch (err) {
        srv.lastError = err && err.message ? err.message : String(err);
        saveData();
        toast('已保存，但连接失败：' + srv.lastError);
      }
      renderPage();
    });

    var btnCancel = h('button', 'xqm-btn', '取消');
    btnCancel.type = 'button';
    btnCancel.addEventListener('click', function () { state.api.closeSheet(); });
    row.appendChild(btnSave);
    row.appendChild(btnCancel);
    box.appendChild(row);
    state.api.openSheet([box]);
  }

  function openTestToolSheet(srv, tool) {
    var box = h('div');
    var title = h('h3', '', '测试工具：' + tool.name);
    title.style.cssText = 'margin:0 0 6px;font-size:16px;';
    box.appendChild(title);
    if (tool.description) {
      var desc = h('p', '', tool.description);
      desc.style.cssText = 'margin:0 0 8px;font-size:12.5px;color:#64748b;';
      box.appendChild(desc);
    }

    var sampleArgs = {};
    try {
      var props = tool.inputSchema && tool.inputSchema.properties;
      if (props) Object.keys(props).forEach(function (k) { sampleArgs[k] = ''; });
    } catch (_) {}

    box.appendChild(h('label', 'xqm-f-label', '输入参数（JSON 格式）'));
    var ta = h('textarea', 'xqm-textarea');
    ta.value = JSON.stringify(sampleArgs, null, 2);
    box.appendChild(ta);

    var outPre = h('pre', 'xqm-pre', '点击下方「运行测试」查看返回结果');
    box.appendChild(outPre);

    var row = h('div', 'xqm-btn-row');
    var btnRun = h('button', 'xqm-btn primary', '运行测试');
    btnRun.type = 'button';
    btnRun.addEventListener('click', async function () {
      var args = {};
      try { args = JSON.parse(ta.value || '{}'); } catch (e) { toast('参数 JSON 格式有误'); return; }
      outPre.textContent = '调用中…';
      try {
        var res = await callMcpTool(srv, tool.name, args, '手动测试');
        outPre.textContent = res || '（空返回）';
      } catch (err) {
        outPre.textContent = '错误：' + (err && err.message ? err.message : String(err));
      }
    });
    var btnClose = h('button', 'xqm-btn', '返回');
    btnClose.type = 'button';
    btnClose.addEventListener('click', function () { openServerDetail(srv); });
    row.appendChild(btnRun);
    row.appendChild(btnClose);
    box.appendChild(row);
    state.api.openSheet([box]);
  }

  function openServerDetail(srv) {
    var box = h('div');
    var title = h('h3', '', srv.name);
    title.style.cssText = 'margin:0 0 4px;font-size:17px;';
    box.appendChild(title);
    var urlEl = h('div', '', srv.url);
    urlEl.style.cssText = 'font-size:12px;color:#64748b;word-break:break-all;margin-bottom:10px;';
    box.appendChild(urlEl);

    if (srv.lastError) {
      var errBox = h('div', '', '上次连接报错：' + srv.lastError);
      errBox.style.cssText = 'font-size:12px;color:#dc2626;background:#fff1f2;padding:8px 10px;border-radius:10px;margin-bottom:10px;';
      box.appendChild(errBox);
    }

    var toolsTitle = h('div', '', '工具列表（' + (srv.tools ? srv.tools.length : 0) + ' 个）');
    toolsTitle.style.cssText = 'font-size:13px;font-weight:700;color:#334155;margin:8px 0;';
    box.appendChild(toolsTitle);

    if (!srv.tools || !srv.tools.length) {
      var emp = h('div', '', '暂无工具，请点下方「重新拉取工具」。');
      emp.style.cssText = 'font-size:12.5px;color:#64748b;padding:10px 0;';
      box.appendChild(emp);
    } else {
      srv.tools.forEach(function (t) {
        var item = h('div', 'xqm-tool-item');
        var info = h('div');
        info.style.cssText = 'flex:1;min-width:0;';
        var nm = h('div', '', t.name);
        nm.style.cssText = 'font-size:13.5px;font-weight:600;color:#181d2b;';
        var ds = h('div', '', t.description || '无说明');
        ds.style.cssText = 'font-size:11.5px;color:#64748b;margin-top:2px;';
        info.appendChild(nm);
        info.appendChild(ds);

        var right = h('div');
        right.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';
        var testBtn = h('button', 'xqm-pill', '测试');
        testBtn.type = 'button';
        testBtn.style.height = '28px';
        testBtn.style.padding = '0 10px';
        testBtn.style.fontSize = '12px';
        testBtn.addEventListener('click', function () { openTestToolSheet(srv, t); });

        var tg = h('button', 'xqm-chk' + (t.enabled !== false ? ' on' : ''), t.enabled !== false ? '✓' : '');
        tg.type = 'button';
        tg.addEventListener('click', function () {
          t.enabled = (t.enabled === false);
          tg.className = 'xqm-chk' + (t.enabled ? ' on' : '');
          tg.textContent = t.enabled ? '✓' : '';
          saveData();
          renderPage();
        });
        right.appendChild(testBtn);
        right.appendChild(tg);
        item.appendChild(info);
        item.appendChild(right);
        box.appendChild(item);
      });
    }

    var row = h('div', 'xqm-btn-row');
    var btnSync = h('button', 'xqm-btn primary', '重新拉取工具');
    btnSync.type = 'button';
    btnSync.addEventListener('click', async function () {
      toast('正在连接 ' + srv.name + ' …');
      try {
        var ts = await syncServerTools(srv);
        toast('已刷新，共 ' + ts.length + ' 个工具');
      } catch (err) {
        srv.lastError = err && err.message ? err.message : String(err);
        saveData();
        toast('连接失败：' + srv.lastError);
      }
      renderPage();
      openServerDetail(srv);
    });

    var btnEdit = h('button', 'xqm-btn', '编辑配置');
    btnEdit.type = 'button';
    btnEdit.addEventListener('click', function () { openServerForm(srv); });

    var btnDel = h('button', 'xqm-btn danger', '删除');
    btnDel.type = 'button';
    btnDel.addEventListener('click', function () {
      state.servers = state.servers.filter(function (x) { return x.id !== srv.id; });
      delete state.sessions[srv.id];
      saveData();
      state.api.closeSheet();
      renderPage();
      toast('已删除服务器：' + srv.name);
    });

    row.appendChild(btnSync);
    row.appendChild(btnEdit);
    row.appendChild(btnDel);
    box.appendChild(row);
    state.api.openSheet([box]);
  }

  function openLogsSheet() {
    var box = h('div');
    var title = h('h3', '', 'MCP 调用日志（最近 30 条）');
    title.style.cssText = 'margin:0 0 10px;font-size:16px;';
    box.appendChild(title);

    if (!state.logs.length) {
      var emp = h('div', '', '还没有调用记录。发一条链接、用「搜 关键词」或点进服务器里「测试」即可看到记录。');
      emp.style.cssText = 'font-size:13px;color:#64748b;padding:16px 0;';
      box.appendChild(emp);
    } else {
      state.logs.forEach(function (lg) {
        var it = h('div', 'xqm-log-item');
        var head = h('div', '', (lg.ok ? '✅ ' : '❌ ') + '[' + (lg.tag || 'MCP') + '] ' + lg.server + ' / ' + lg.tool + ' · ' + lg.ms + 'ms · ' + lg.time);
        head.style.fontWeight = '600';
        it.appendChild(head);
        var pre = h('pre', 'xqm-pre', '参数: ' + JSON.stringify(lg.args || {}) + '\n返回: ' + (lg.result || ''));
        it.appendChild(pre);
        box.appendChild(it);
      });
    }

    var row = h('div', 'xqm-btn-row');
    if (state.logs.length) {
      var btnClr = h('button', 'xqm-btn danger', '清空日志');
      btnClr.type = 'button';
      btnClr.addEventListener('click', function () { state.logs = []; openLogsSheet(); });
      row.appendChild(btnClr);
    }
    var btnClose = h('button', 'xqm-btn', '关闭');
    btnClose.type = 'button';
    btnClose.addEventListener('click', function () { state.api.closeSheet(); });
    row.appendChild(btnClose);
    box.appendChild(row);
    state.api.openSheet([box]);
  }

  function renderPage(bodyEl) {
    var body = bodyEl || document.getElementById(SCREEN_ID + '-body');
    if (!body) return;
    body.innerHTML = '';

    var top = h('div', 'xqm-top');
    var backBtn = h('button', 'xqm-back', '‹');
    backBtn.type = 'button';
    backBtn.addEventListener('click', function () {
      if (state.api && state.api.back) state.api.back();
    });
    var acts = h('div', 'xqm-acts');
    var btnAdd = h('button', 'xqm-pill dark', '＋ 添加服务器');
    btnAdd.type = 'button';
    btnAdd.addEventListener('click', function () { openServerForm(null); });
    var btnLog = h('button', 'xqm-pill', '日志 (' + state.logs.length + ')');
    btnLog.type = 'button';
    btnLog.addEventListener('click', openLogsSheet);
    acts.appendChild(btnAdd);
    acts.appendChild(btnLog);
    top.appendChild(backBtn);
    top.appendChild(acts);
    body.appendChild(top);

    var activeTools = getActiveToolsCatalog().length;
    var hero = h('div', 'xqm-hero');
    hero.appendChild(h('h2', 'xqm-title', 'MCP 连接'));
    hero.appendChild(h('p', 'xqm-sub', 'v' + EXT_VER + ' · 已配置 ' + state.servers.length + ' 个服务器 · 当前已启用 ' + activeTools + ' 个工具'));
    body.appendChild(hero);

    // 全局设置卡片
    var panel = h('div', 'xqm-panel');

    var rPreLink = h('div', 'xqm-row');
    var rPreLinkTxt = h('div');
    rPreLinkTxt.innerHTML = '<strong>链接自动预解析<span class="xqm-badge">省次 · 仅1次请求</span></strong><small>发抖音/小红书/网页链接时先后台解析再发给 AI，不重复扣费</small>';
    rPreLink.appendChild(rPreLinkTxt);
    rPreLink.appendChild(makeToggle(state.opts.prefetchLink, function (v) {
      state.opts.prefetchLink = !!v;
      saveData();
      toast(v ? '已开启链接自动预解析' : '已关闭链接自动预解析');
    }));
    panel.appendChild(rPreLink);

    var rPreSearch = h('div', 'xqm-row');
    var rPreSearchTxt = h('div');
    rPreSearchTxt.innerHTML = '<strong>前缀触发前置搜索<span class="xqm-badge">省次 · 仅1次请求</span></strong><small>消息以「搜 」「/s 」「查一下 」开头时先后台搜完再发给 AI</small>';
    rPreSearch.appendChild(rPreSearchTxt);
    rPreSearch.appendChild(makeToggle(state.opts.prefetchSearch, function (v) {
      state.opts.prefetchSearch = !!v;
      saveData();
      toast(v ? '已开启前缀前置搜索' : '已关闭前缀前置搜索');
    }));
    panel.appendChild(rPreSearch);

    var rMem = h('div', 'xqm-row');
    var rMemTxt = h('div');
    rMemTxt.innerHTML = '<strong>跨轮记住搜索与链接详情</strong><small>下一轮继续追问搜索结果或链接细节时，后台自动带回文字回顾（不串角色、不额外扣费）</small>';
    rMem.appendChild(rMemTxt);
    rMem.appendChild(makeToggle(state.opts.rememberInChat !== false, function (v) {
      state.opts.rememberInChat = !!v;
      saveData();
      toast(v ? '已开启跨轮搜索记忆' : '已关闭跨轮搜索记忆');
    }));
    panel.appendChild(rMem);

    var rInsp = h('div', 'xqm-row');
    var rInspTxt = h('div');
    rInspTxt.innerHTML = '<strong>AI 搜完自动看图再分享<span class="xqm-badge">0 额外次数</span></strong><small>AI 搜到小红书/抖音/B站/公众号/X 链接时，后台自动顺手抓配图与热评给 AI 看（纯文本模型请关闭）</small>';
    rInsp.appendChild(rInspTxt);
    rInsp.appendChild(makeToggle(state.opts.autoInspectMedia !== false, function (v) {
      state.opts.autoInspectMedia = !!v;
      saveData();
      toast(v ? '已开启 AI 搜完自动看图' : '已关闭 AI 搜完自动看图');
    }));
    panel.appendChild(rInsp);

    var rAuto = h('div', 'xqm-row');
    var rAutoTxt = h('div');
    rAutoTxt.innerHTML = '<strong>启用 AI 自动调用<span class="xqm-badge">防漏代码兜底</span></strong><small>关闭可确保 100% 永不多扣费；开启时若已预解析链接也会自动跳过</small>';
    rAuto.appendChild(rAutoTxt);
    rAuto.appendChild(makeToggle(state.opts.enabled, function (v) {
      state.opts.enabled = !!v;
      saveData();
      toast(v ? '已开启 AI 自动调用' : '已关闭 AI 自动调用（纯省次模式）');
    }));
    panel.appendChild(rAuto);

    var rRounds = h('div', 'xqm-row');
    var rRoundsTxt = h('div');
    rRoundsTxt.innerHTML = '<strong>单轮最多搜索次数</strong><small>平时只搜 1 次花 2 次额度；设为 2 轮时搜歪可补搜 1 次（最多花 3 次额度）</small>';
    var selRounds = document.createElement('select');
    selRounds.className = 'xqm-sel';
    [
      { v: 1, t: '1 轮（最省）' },
      { v: 2, t: '2 轮（推荐）' },
      { v: 3, t: '3 轮' }
    ].forEach(function (opt) {
      var oEl = document.createElement('option');
      oEl.value = String(opt.v);
      oEl.textContent = opt.t;
      if (Number(state.opts.maxRounds || 2) === opt.v) oEl.selected = true;
      selRounds.appendChild(oEl);
    });
    selRounds.addEventListener('change', function () {
      state.opts.maxRounds = Math.max(1, Math.min(3, Number(selRounds.value) || 2));
      saveData();
      toast('单轮最多搜索已设为 ' + state.opts.maxRounds + ' 轮');
    });
    rRounds.appendChild(rRoundsTxt);
    rRounds.appendChild(selRounds);
    panel.appendChild(rRounds);

    var rSum = h('div', 'xqm-row');
    var rSumTxt = h('div');
    rSumTxt.innerHTML = '<strong>记忆总结时跳过 MCP</strong><small>避免总结记忆时额外消耗 Token</small>';
    rSum.appendChild(rSumTxt);
    rSum.appendChild(makeToggle(state.opts.skipSummary, function (v) {
      state.opts.skipSummary = !!v;
      saveData();
    }));
    panel.appendChild(rSum);

    body.appendChild(panel);

    // 服务器列表
    var list = h('div', 'xqm-list');
    if (!state.servers.length) {
      var emp = h('div', 'xqm-empty');
      emp.innerHTML = '还没有连接任何 MCP 服务器<br/>点右上角 <strong>＋ 添加服务器</strong>，填入远程 Streamable HTTP / SSE 地址即可使用。<br/><span style="font-size:12px;opacity:.85;">推荐先添 Exa 联网搜索 MCP：<br/>https://mcp.exa.ai/mcp</span>';
      list.appendChild(emp);
    } else {
      state.servers.forEach(function (srv, idx) {
        var pal = PASTELS[idx % PASTELS.length];
        var card = h('div', 'xqm-card');
        card.style.background = pal.bg;
        card.style.color = pal.ink;

        var ico = h('div', 'xqm-ico', srv.lastError ? '⚠️' : '🔌');
        var mid = h('div', 'xqm-mid');
        mid.appendChild(h('div', 'xqm-name', srv.name));
        var enabledCnt = (srv.tools || []).filter(function (t) { return t.enabled !== false; }).length;
        var metaTxt = srv.lastError
          ? ('连接异常：' + srv.lastError)
          : (enabledCnt + '/' + (srv.tools ? srv.tools.length : 0) + ' 个工具可用 · ' + srv.url);
        var meta = h('div', 'xqm-meta', metaTxt);
        meta.style.color = pal.sub;
        mid.appendChild(meta);

        var chk = h('button', 'xqm-chk' + (srv.enabled ? ' on' : ''), srv.enabled ? '✓' : '');
        chk.type = 'button';
        chk.addEventListener('click', function (e) {
          e.stopPropagation();
          srv.enabled = !srv.enabled;
          saveData();
          renderPage(body);
          toast(srv.name + (srv.enabled ? ' 已启用' : ' 已停用'));
        });

        card.addEventListener('click', function () { openServerDetail(srv); });
        card.appendChild(ico);
        card.appendChild(mid);
        card.appendChild(chk);
        list.appendChild(card);
      });
    }
    body.appendChild(list);
  }

  /* ==================== 注册到夏青Phone 扩展中心 ==================== */
  if (window.XQExt && typeof window.XQExt.register === 'function') {
    window.XQExt.register({
      name: EXT_NAME,
      version: EXT_VER,
      author: '夏青Phone 扩展',
      desc: '连接远程 Streamable HTTP / SSE MCP，支持 AI 搜完自动看图再分享（0 额外次数）与跨轮搜索记忆',
      onEnable: function (api) {
        state.api = api;
        state.store = typeof api.storage === 'function' ? api.storage(EXT_ID) : { get: function (_, d) { return d; }, set: function () {} };
        loadData();
        injectCss();
        api.addScreen(SCREEN_ID, 'MCP 连接', renderPage, true);
        installLlmHook();
      },
      onSettings: function (api) {
        if (api && api.go) api.go(SCREEN_ID);
        else if (state.api && state.api.go) state.api.go(SCREEN_ID);
      },
      onDisable: function () {
        uninstallLlmHook();
        var st = document.getElementById('xqm-style');
        if (st && st.parentNode) st.parentNode.removeChild(st);
        var sec = document.getElementById(SCREEN_ID);
        if (sec && sec.parentNode) sec.parentNode.removeChild(sec);
      }
    });
  }
})();