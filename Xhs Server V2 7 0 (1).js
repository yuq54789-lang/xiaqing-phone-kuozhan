#!/usr/bin/env node
/**
 * 夏青Phone · Termux 本地国内链接全家桶 + 本地 MCP + 万能 MCP 跨域中转 (v2.7.0)
 * 1) 链接直读：POST /parse-any（支持小红书 / 抖音 / B站 / 微信公众号 + 热门评论区增强抓取 + Range 分段抽帧 + 可选小号 Cookie）
 * 2) 本地 MCP：POST /mcp（填 http://127.0.0.1:8787/mcp 到「MCP 连接」，让 AI 主动搜真实 B站视频与热门分享给你）
 * 3) 万能 MCP 跨域中转：/mcp-proxy?url=<远程MCP地址>（100% 绕过浏览器 Failed to fetch / CORS 拦截，适配 Tavily / 博查等远程 MCP）
 * 启动后监听：http://127.0.0.1:8787
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const VERSION = '2.7.0';
const COOKIE_FILE = path.join(os.homedir(), 'xhs-cookies.json');

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// B站 WBI 签名置换表（前 32 位用于生成 mixinKey）
const BILI_WBI_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13
];

let biliSessionCache = {
  cookie: '',
  mixinKey: '',
  ts: 0
};

let HAS_FFMPEG = false;
async function checkFfmpeg() {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    HAS_FFMPEG = true;
  } catch (_) {
    HAS_FFMPEG = false;
  }
}

/* -------------------- 本地小号 Cookie 存储（仅存手机本机） -------------------- */
function loadLocalCookies() {
  try {
    if (fs.existsSync(COOKIE_FILE)) {
      const data = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf-8'));
      return {
        xhs: String(data.xhs || '').trim(),
        douyin: String(data.douyin || '').trim(),
        bilibili: String(data.bilibili || '').trim()
      };
    }
  } catch (_) {}
  return { xhs: '', douyin: '', bilibili: '' };
}

function saveLocalCookies(next) {
  const cur = loadLocalCookies();
  const merged = {
    xhs: next.xhs !== undefined ? String(next.xhs || '').trim() : cur.xhs,
    douyin: next.douyin !== undefined ? String(next.douyin || '').trim() : cur.douyin,
    bilibili: next.bilibili !== undefined ? String(next.bilibili || '').trim() : cur.bilibili
  };
  fs.writeFileSync(COOKIE_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
  return merged;
}

/* -------------------- 通用工具函数 -------------------- */
function setCors(res, req) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  const reqHeaders = req && req.headers && req.headers['access-control-request-headers'];
  res.setHeader(
    'Access-Control-Allow-Headers',
    reqHeaders || 'Content-Type, Authorization, X-Requested-With, Range, Mcp-Session-Id, X-Api-Key, X-Tavily-Access-Mode'
  );
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type, Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, obj) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function decodeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTags(html) {
  if (!html) return '';
  return decodeHtml(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|section|blockquote|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pickMeta(html, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const r1 = new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']*)["']`, 'i');
  const r2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${esc}["']`, 'i');
  const m = html.match(r1) || html.match(r2);
  return m ? decodeHtml(m[1]).trim() : '';
}

function extractUrlFromText(input) {
  const s = String(input || '').trim();
  const m = s.match(/https?:\/\/[^\s"'<>()（）【】《》]+/i);
  if (!m) return s;
  return m[0].replace(/[.,;!?，。；！？、]+$/, '');
}

function detectPlatform(url) {
  const u = String(url || '').toLowerCase();
  if (/(xiaohongshu\.com|xhslink\.com)/.test(u)) return 'xhs';
  if (/(douyin\.com|iesdouyin\.com)/.test(u)) return 'douyin';
  if (/(bilibili\.com|b23\.tv)/.test(u)) return 'bilibili';
  if (/mp\.weixin\.qq\.com/.test(u)) return 'wechat';
  return 'unknown';
}

function clampMaxComments(opts) {
  if (opts && opts.fetchComments === false) return 0;
  const n = Number(opts?.maxComments ?? 10);
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.max(1, Math.min(25, Math.round(n)));
}

function cleanCommentText(text, maxLen = 160) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: 'follow',
      ...opts,
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function safeJsonFetch(url, opts = {}, timeoutMs = 12000) {
  const res = await fetchWithTimeout(url, opts, timeoutMs);
  const text = await res.text();
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return { ok: false, status: res.status, isHtml: /^<!doctype|^<html/i.test(trimmed), data: null, raw: trimmed.slice(0, 120) };
  }
  try {
    return { ok: res.ok, status: res.status, isHtml: false, data: JSON.parse(trimmed), raw: '' };
  } catch (_) {
    return { ok: false, status: res.status, isHtml: false, data: null, raw: trimmed.slice(0, 120) };
  }
}

function isXhsGenericLogoUrl(u) {
  const s = String(u || '').toLowerCase();
  if (!s) return true;
  return /(fe-static|picasso-static|favicon|\/logo|xiaohongshu\.com\/.*logo|xhs-logo|icon_)/i.test(s);
}

async function fetchImageAsDataUrl(imgUrl, referer = '', maxBytes = 4 * 1024 * 1024) {
  if (!imgUrl) return null;
  let u = String(imgUrl).trim();
  if (u.startsWith('//')) u = 'https:' + u;
  if (/^http:\/\/[^/]*(xhscdn\.com|xiaohongshu\.com)/i.test(u)) {
    u = u.replace(/^http:\/\//i, 'https://');
  }
  if (!/^https?:\/\//i.test(u)) return null;
  try {
    const baseHeaders = {
      'User-Agent': UA_MOBILE,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
    };
    let res = await fetchWithTimeout(u, { headers: referer ? { ...baseHeaders, Referer: referer } : baseHeaders }, 12000);
    if (!res.ok && referer) {
      res = await fetchWithTimeout(u, { headers: baseHeaders }, 12000);
    }
    if (!res.ok) return null;
    let ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (ct === 'application/octet-stream') ct = 'image/jpeg';
    if (!ct.startsWith('image/')) return null;
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > maxBytes) return null;
    const b64 = Buffer.from(ab).toString('base64');
    return `data:${ct};base64,${b64}`;
  } catch (_) {
    return null;
  }
}

async function extractVideoFrames(videoUrl, referer = '', frameCount = 6) {
  if (!HAS_FFMPEG || !videoUrl || frameCount <= 0) return { duration: 0, frames: [] };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xq-vid-'));
  const vidPath = path.join(tmpDir, 'video.mp4');
  try {
    const headers = { 'User-Agent': UA_MOBILE };
    if (referer) headers.Referer = referer;
    let res = await fetchWithTimeout(videoUrl, { headers }, 25000);
    if (!res.ok && referer) {
      res = await fetchWithTimeout(videoUrl, { headers: { 'User-Agent': UA_MOBILE } }, 25000);
    }
    if (!res.ok) return { duration: 0, frames: [] };
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > 45 * 1024 * 1024) return { duration: 0, frames: [] };
    fs.writeFileSync(vidPath, Buffer.from(ab));

    let duration = 0;
    try {
      const { stderr } = await execFileAsync('ffmpeg', ['-i', vidPath], { timeout: 8000 }).catch((e) => e);
      const dm = String(stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (dm) duration = Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]);
    } catch (_) {}

    const count = Math.max(1, Math.min(10, Number(frameCount) || 6));
    const outFrames = [];
    for (let i = 0; i < count; i++) {
      const outPath = path.join(tmpDir, `f_${i}.jpg`);
      const ts = duration > 1 ? ((i + 0.5) / count) * duration : i * 1.5;
      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            ts.toFixed(2),
            '-i',
            vidPath,
            '-frames:v',
            '1',
            '-vf',
            "scale='min(720,iw)':-2",
            '-q:v',
            '5',
            outPath
          ],
          { timeout: 12000 }
        );
        if (fs.existsSync(outPath)) {
          const buf = fs.readFileSync(outPath);
          if (buf.length > 0) {
            outFrames.push(`data:image/jpeg;base64,${buf.toString('base64')}`);
          }
        }
      } catch (_) {}
    }
    return { duration: Math.round(duration), frames: outFrames };
  } catch (_) {
    return { duration: 0, frames: [] };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

function extractBalancedJson(str, startIdx) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  let started = false;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      depth++;
      started = true;
    } else if (ch === '}') {
      depth--;
      if (started && depth === 0) return str.slice(startIdx, i + 1);
    }
  }
  return '';
}

function fmtCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n || '');
  if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(v);
}

/* -------------------- 1. 小红书解析（含多路径首屏热评 + 可选 Cookie 评论接口） -------------------- */
function formatXhsCommentList(rawList, noteAuthor, maxComments) {
  if (!Array.isArray(rawList) || !rawList.length || maxComments <= 0) return [];
  const out = [];
  const seen = new Set();
  for (const c of rawList) {
    if (!c || typeof c !== 'object') continue;
    const msg = cleanCommentText(c.content || c.text || '', 160);
    if (!msg) continue;
    const userObj = c.userInfo || c.user_info || c.user || {};
    const uname = userObj.nickname || userObj.nickName || userObj.name || '网友';
    const isAuthor = !!(noteAuthor && uname === noteAuthor);
    const likes = c.likeCount ?? c.like_count ?? c.likedCount ?? '';
    const likeTag = (likes !== '' && Number(likes) > 0) ? ` [赞${fmtCount(likes)}]` : '';
    const key = `${uname}::${msg}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let line = `${uname}${isAuthor ? '(作者)' : ''}${likeTag}：${msg}`;
    const subs = c.subComments || c.sub_comments || [];
    if (Array.isArray(subs) && subs.length) {
      const subParts = [];
      for (const sc of subs.slice(0, 2)) {
        const sm = cleanCommentText(sc?.content || sc?.text || '', 90);
        if (!sm) continue;
        const suObj = sc?.userInfo || sc?.user_info || sc?.user || {};
        const su = suObj.nickname || suObj.nickName || '网友';
        subParts.push(`↳ ${su}${noteAuthor && su === noteAuthor ? '(作者)' : ''}：${sm}`);
      }
      if (subParts.length) line += '\n  ' + subParts.join('\n  ');
    }
    out.push(line);
    if (out.length >= maxComments) break;
  }
  return out;
}

function collectXhsCommentsFromState(state, entry, noteAuthor, maxComments) {
  if (!state || maxComments <= 0) return [];
  const candidates = [
    entry?.comments?.list,
    Array.isArray(entry?.comments) ? entry.comments : null,
    state?.note?.comments?.list,
    state?.noteData?.data?.commentData?.comments,
    state?.noteData?.data?.comments?.list,
    state?.noteData?.data?.comments,
    state?.noteData?.comments?.list,
    state?.noteData?.comments,
    state?.comments?.list
  ];
  for (const cand of candidates) {
    if (Array.isArray(cand) && cand.length) {
      const formatted = formatXhsCommentList(cand, noteAuthor, maxComments);
      if (formatted.length) return formatted;
    }
  }
  return [];
}

function extractXhsFromHtml(html, maxComments = 10) {
  let title = '';
  let desc = '';
  let author = '';
  let tags = [];
  let stats = {};
  let imgUrls = [];
  let videoUrl = '';
  let mediaType = 'image';
  let comments = [];
  let noteId = '';

  const marker = 'window.__INITIAL_STATE__=';
  const idx = html.indexOf(marker);
  if (idx >= 0) {
    const jsonStart = html.indexOf('{', idx + marker.length);
    if (jsonStart >= 0) {
      const rawJson = extractBalancedJson(html, jsonStart)
        .replace(/:\s*undefined\b/g, ':null')
        .replace(/,\s*undefined\b/g, ',null');
      try {
        const state = JSON.parse(rawJson);
        const noteMap = state?.note?.noteDetailMap || {};
        let entry = null;
        for (const k of Object.keys(noteMap)) {
          const cand = noteMap[k];
          const n = cand?.note;
          if (n && (n.title || n.desc || (Array.isArray(n.imageList) && n.imageList.length) || n.video)) {
            entry = cand;
            if (!noteId && k && k !== 'undefined') noteId = k;
            break;
          }
        }
        const note =
          entry?.note ||
          state?.note?.note ||
          state?.noteData?.data?.noteData ||
          state?.noteData?.noteData ||
          null;
        if (note) {
          noteId = note.noteId || note.id || noteId;
          title = note.title || '';
          desc = note.desc || '';
          author = note.user?.nickname || note.user?.nickName || '';
          if (Array.isArray(note.tagList)) {
            tags = note.tagList.map((t) => t?.name).filter(Boolean);
          }
          const ic = note.interactInfo || {};
          stats = {
            likes: ic.likedCount || note.likes || '',
            collects: ic.collectedCount || note.collects || '',
            comments: ic.commentCount || note.comments || ''
          };
          if (Array.isArray(note.imageList)) {
            imgUrls = note.imageList
              .map((it) => {
                if (!it) return '';
                if (typeof it === 'string') return it;
                const il = Array.isArray(it.infoList) ? it.infoList : [];
                const dft = il.find((x) => x && x.imageScene === 'WB_DFT') || il[il.length - 1] || il[0];
                return it.urlDefault || dft?.url || it.urlPre || it.url || '';
              })
              .filter((u) => u && !isXhsGenericLogoUrl(u));
          }
          if (note.type === 'video' || note.video) {
            mediaType = 'video';
            const h264 = note.video?.media?.stream?.h264;
            if (Array.isArray(h264) && h264.length) {
              videoUrl = h264[0]?.masterUrl || h264[0]?.backupUrls?.[0] || '';
            }
            if (!videoUrl && note.video?.consumer?.originVideoKey) {
              videoUrl = 'https://sns-video-bd.xhscdn.com/' + note.video.consumer.originVideoKey;
            }
          }
        }
        comments = collectXhsCommentsFromState(state, entry, author, maxComments);
      } catch (_) {}
    }
  }

  if (!title) {
    const ogT = pickMeta(html, 'og:title').replace(/\s*-\s*小红书\s*$/, '').trim();
    if (ogT && ogT !== '小红书' && ogT !== '小红书 - 你的生活兴趣社区' && ogT !== '小红书 - 你的生活指南') {
      title = ogT;
    }
  }
  if (!desc) {
    const ogD = (pickMeta(html, 'description') || pickMeta(html, 'og:description') || '').trim();
    if (ogD && !/小红书.*你的生活(指南|兴趣社区)/i.test(ogD)) {
      desc = ogD;
    }
  }
  if (!imgUrls.length) {
    const ogImg = pickMeta(html, 'og:image');
    if (ogImg && !isXhsGenericLogoUrl(ogImg)) imgUrls.push(ogImg);
  }
  if (!imgUrls.length) {
    const mImgs = html.match(/https?:\/\/sns-(?:webpic|img)-[a-z0-9-]+\.xhscdn\.com\/[^"'\s<>]+/gi) || [];
    for (const u of mImgs) {
      if (!isXhsGenericLogoUrl(u) && !imgUrls.includes(u)) imgUrls.push(u);
      if (imgUrls.length >= 6) break;
    }
  }
  return { noteId, title, desc, author, tags, stats, imgUrls, videoUrl, mediaType, comments };
}

function scoreXhsParsed(p) {
  if (!p) return 0;
  return (p.imgUrls.length * 10) + (p.videoUrl ? 15 : 0) + (p.desc ? 8 : 0) + (p.title ? 4 : 0) + (p.author ? 2 : 0);
}

async function parseXhs(rawUrl, opts) {
  const cookies = loadLocalCookies();
  const ck = String(opts.xhsCookie || cookies.xhs || '').trim();
  const maxComments = clampMaxComments(opts);

  const makeHeaders = (ua) => {
    const h = {
      'User-Agent': ua,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    };
    if (ck) h.Cookie = ck;
    return h;
  };

  let best = null;
  let bestComments = [];
  let finalUrl = rawUrl;

  const tryFetch = async (targetUrl, ua) => {
    try {
      const r = await fetchWithTimeout(targetUrl, { headers: makeHeaders(ua) });
      const html = await r.text();
      const parsed = extractXhsFromHtml(html, maxComments);
      if (parsed.comments && parsed.comments.length > bestComments.length) {
        bestComments = parsed.comments;
      }
      if (scoreXhsParsed(parsed) > scoreXhsParsed(best)) {
        best = parsed;
        finalUrl = r.url || targetUrl;
      }
      return r.url || targetUrl;
    } catch (_) {
      return targetUrl;
    }
  };

  // 第 1 次：优先用移动端 UA 抓原始链接（对小红书短链最友好）
  const urlAfterMob = await tryFetch(rawUrl, UA_MOBILE);

  // 第 2 次：如果移动端没拿到真图/正文，尝试把 explore/<id> 转成 discovery/item/<id>
  if (scoreXhsParsed(best) < 10) {
    const mId = String(urlAfterMob || '').match(/\/(?:explore|discovery\/item)\/([0-9a-fA-F]{24})(.*)$/);
    if (mId) {
      const discUrl = `https://www.xiaohongshu.com/discovery/item/${mId[1]}${mId[2] || ''}`;
      if (discUrl !== urlAfterMob) {
        await tryFetch(discUrl, UA_MOBILE);
      }
    }
  }

  // 第 3 次：如果还没拿到正文/图，或者开启了评论抓取但移动端 HTML 没带出评论，尝试桌面端补抓一次
  if (scoreXhsParsed(best) < 10 || (maxComments > 0 && bestComments.length === 0)) {
    await tryFetch(finalUrl || rawUrl, UA_DESKTOP);
  }

  const parsed = best || { noteId: '', title: '', desc: '', author: '', tags: [], stats: {}, imgUrls: [], videoUrl: '', mediaType: 'image', comments: [] };
  let { noteId, title, desc, author, tags, stats, imgUrls, videoUrl, mediaType } = parsed;
  let comments = bestComments.length ? bestComments : (parsed.comments || []);

  // 第 4 次（可选增强）：若用户配了小红书小号 Cookie 且页面未自带评论，软尝试官方评论页接口
  if (maxComments > 0 && !comments.length && ck) {
    const nid = noteId || (String(finalUrl).match(/\/(?:explore|discovery\/item)\/([0-9a-fA-F]{24})/)?.[1] || '');
    const xsecMatch = String(finalUrl).match(/[?&]xsec_token=([^&]+)/);
    if (nid) {
      try {
        const cUrl = `https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id=${encodeURIComponent(nid)}&cursor=&top_comment_id=&image_formats=jpg,webp,avif` +
          (xsecMatch ? `&xsec_token=${xsecMatch[1]}` : '');
        const cr = await safeJsonFetch(cUrl, {
          headers: {
            'User-Agent': UA_DESKTOP,
            Referer: 'https://www.xiaohongshu.com/',
            Origin: 'https://www.xiaohongshu.com',
            Cookie: ck
          }
        }, 6000);
        const rawList = cr.data?.data?.comments;
        if (Array.isArray(rawList) && rawList.length) {
          comments = formatXhsCommentList(rawList, author, maxComments);
        }
      } catch (_) {}
    }
  }

  const wantMedia = opts.sendImages !== false;
  const maxImages = wantMedia ? Math.max(0, Math.min(9, Number(opts.maxImages ?? 4))) : 0;
  const images = [];
  let frames = [];
  let duration = 0;

  if (wantMedia && mediaType === 'video' && videoUrl && opts.enableVideoFrames !== false) {
    const vf = await extractVideoFrames(videoUrl, 'https://www.xiaohongshu.com/', opts.frameCount || 6);
    frames = vf.frames;
    duration = vf.duration;
  }
  const coverLimit = frames.length ? 0 : maxImages;
  for (const u of imgUrls.slice(0, coverLimit)) {
    const dataUrl = await fetchImageAsDataUrl(u, 'https://www.xiaohongshu.com/');
    if (dataUrl) images.push(dataUrl);
  }

  if (!title && !desc && !images.length && !frames.length) {
    throw new Error('小红书未提取到笔记正文和图片（可能链接已失效，或触发了登录验证；可尝试填入小号 Cookie）');
  }

  const commentNote = (maxComments > 0 && !comments.length)
    ? '小红书该笔记网页未直接附带评论（平台评论接口需动态加密签名，如配置小号 Cookie 成功率会略高）'
    : '';

  return {
    ok: true,
    platform: 'xhs',
    platformName: '小红书',
    mediaType,
    duration,
    url: finalUrl,
    videoUrl: (!frames.length && mediaType === 'video') ? videoUrl : '',
    title: title || '小红书笔记',
    author,
    desc,
    tags,
    stats,
    comments,
    commentNote,
    images,
    frames
  };
}

/* -------------------- 2. 抖音解析（含路由数据 + 软兜底评论尝试） -------------------- */
function formatDouyinComments(rawList, noteAuthor, maxComments) {
  if (!Array.isArray(rawList) || !rawList.length || maxComments <= 0) return [];
  const out = [];
  const seen = new Set();
  for (const c of rawList) {
    if (!c || typeof c !== 'object') continue;
    const msg = cleanCommentText(c.text || c.content || '', 160);
    if (!msg) continue;
    const uname = c.user?.nickname || c.author_name || '网友';
    const isAuthor = !!(noteAuthor && uname === noteAuthor);
    const likes = c.digg_count ?? c.like_count ?? 0;
    const likeTag = Number(likes) > 0 ? ` [赞${fmtCount(likes)}]` : '';
    const key = `${uname}::${msg}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let line = `${uname}${isAuthor ? '(作者)' : ''}${likeTag}：${msg}`;
    const subs = Array.isArray(c.reply_comment) ? c.reply_comment : [];
    if (subs.length) {
      const subParts = [];
      for (const sc of subs.slice(0, 2)) {
        const sm = cleanCommentText(sc?.text || sc?.content || '', 90);
        if (!sm) continue;
        const su = sc?.user?.nickname || '网友';
        subParts.push(`↳ ${su}${noteAuthor && su === noteAuthor ? '(作者)' : ''}：${sm}`);
      }
      if (subParts.length) line += '\n  ' + subParts.join('\n  ');
    }
    out.push(line);
    if (out.length >= maxComments) break;
  }
  return out;
}

async function fetchDouyinCommentsBestEffort(awemeId, noteAuthor, ck, maxComments) {
  if (!awemeId || maxComments <= 0) return [];
  const headersMob = {
    'User-Agent': UA_MOBILE,
    Referer: `https://www.iesdouyin.com/share/video/${awemeId}/`,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  };
  const headersDesk = {
    'User-Agent': UA_DESKTOP,
    Referer: `https://www.douyin.com/video/${awemeId}`,
    Origin: 'https://www.douyin.com',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  };
  if (ck) {
    headersMob.Cookie = ck;
    headersDesk.Cookie = ck;
  }

  const endpoints = [
    {
      url: `https://www.iesdouyin.com/web/api/v2/comment/list/?aweme_id=${awemeId}&cursor=0&count=${maxComments}`,
      headers: headersMob
    },
    {
      url: `https://www.douyin.com/aweme/v1/web/comment/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=${awemeId}&cursor=0&count=${maxComments}&item_type=0`,
      headers: headersDesk
    }
  ];

  for (const ep of endpoints) {
    try {
      const r = await safeJsonFetch(ep.url, { headers: ep.headers }, 6000);
      const list = r.data?.comments;
      if (Array.isArray(list) && list.length) {
        const formatted = formatDouyinComments(list, noteAuthor, maxComments);
        if (formatted.length) return formatted;
      }
    } catch (_) {}
  }
  return [];
}

async function parseDouyin(rawUrl, opts) {
  const cookies = loadLocalCookies();
  const ck = String(opts.douyinCookie || cookies.douyin || '').trim();
  const maxComments = clampMaxComments(opts);
  const baseHeaders = { 'User-Agent': UA_MOBILE, 'Accept-Language': 'zh-CN,zh;q=0.9' };
  if (ck) baseHeaders.Cookie = ck;

  const r1 = await fetchWithTimeout(rawUrl, { headers: baseHeaders });
  const finalUrl = r1.url || rawUrl;
  let html1 = '';
  try {
    html1 = await r1.text();
  } catch (_) {}

  let awemeId = '';
  const idMatch =
    finalUrl.match(/\/(?:video|note|slides)\/(\d+)/) ||
    finalUrl.match(/[?&](?:modal_id|aweme_id|item_ids)=(\d+)/) ||
    html1.match(/"aweme_id"\s*:\s*"(\d+)"/);
  if (idMatch) awemeId = idMatch[1];

  const isNote = /\/(note|slides)\//.test(finalUrl);
  let item = null;
  let shareHtml = html1;
  let embeddedComments = [];

  if (awemeId) {
    const shareUrls = [
      `https://www.iesdouyin.com/share/${isNote ? 'note' : 'video'}/${awemeId}/`,
      `https://m.douyin.com/share/${isNote ? 'note' : 'video'}/${awemeId}/`
    ];
    for (const su of shareUrls) {
      try {
        const rs = await fetchWithTimeout(su, {
          headers: Object.assign({ Referer: 'https://www.douyin.com/' }, baseHeaders)
        });
        const h = await rs.text();
        const mRouter = h.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})<\/script>/);
        if (mRouter) {
          const data = JSON.parse(mRouter[1]);
          const loader = data?.loaderData || {};
          for (const k of Object.keys(loader)) {
            const list = loader[k]?.videoInfoRes?.item_list;
            if (Array.isArray(list) && list.length) {
              item = list[0];
              shareHtml = h;
              const cCand = loader[k]?.commentInfoRes?.comments || loader[k]?.comments || item?.comments;
              if (Array.isArray(cCand) && cCand.length) embeddedComments = cCand;
              break;
            }
          }
        }
        if (item) break;
      } catch (_) {}
    }
  }

  let title = '';
  let desc = '';
  let author = '';
  let tags = [];
  let stats = {};
  let music = '';
  let imgUrls = [];
  let videoUrl = '';
  let mediaType = isNote ? 'image' : 'video';

  if (item) {
    desc = item.desc || '';
    title = desc.split('\n')[0].slice(0, 60) || '抖音作品';
    author = item.author?.nickname || '';
    music = item.music?.title || '';
    if (Array.isArray(item.text_extra)) {
      tags = item.text_extra.map((t) => t?.hashtag_name).filter(Boolean);
    }
    const st = item.statistics || {};
    stats = {
      likes: st.digg_count != null ? fmtCount(st.digg_count) : '',
      comments: st.comment_count != null ? fmtCount(st.comment_count) : '',
      collects: st.collect_count != null ? fmtCount(st.collect_count) : '',
      shares: st.share_count != null ? fmtCount(st.share_count) : ''
    };

    if (Array.isArray(item.images) && item.images.length) {
      mediaType = 'image';
      imgUrls = item.images.map((im) => im?.url_list?.[0]).filter(Boolean);
    } else {
      mediaType = 'video';
      const cover = item.video?.origin_cover?.url_list?.[0] || item.video?.cover?.url_list?.[0] || '';
      if (cover) imgUrls.push(cover);
      const playRaw = item.video?.play_addr?.url_list?.[0] || '';
      if (playRaw) {
        const noWm = playRaw.replace('/playwm/', '/play/');
        try {
          const vr = await fetchWithTimeout(noWm, {
            method: 'GET',
            headers: { 'User-Agent': UA_MOBILE, Range: 'bytes=0-1' }
          }, 10000);
          videoUrl = (vr.ok && vr.url) ? vr.url : noWm;
        } catch (_) {
          videoUrl = noWm;
        }
      }
    }
  } else {
    title = pickMeta(shareHtml, 'og:title') || pickMeta(shareHtml, 'title');
    desc = pickMeta(shareHtml, 'description') || pickMeta(shareHtml, 'og:description');
    const ogImg = pickMeta(shareHtml, 'og:image');
    if (ogImg) imgUrls.push(ogImg);
  }

  let comments = formatDouyinComments(embeddedComments, author, maxComments);
  if (maxComments > 0 && !comments.length && awemeId) {
    comments = await fetchDouyinCommentsBestEffort(awemeId, author, ck, maxComments);
  }

  const wantMedia = opts.sendImages !== false;
  const maxImages = wantMedia ? Math.max(0, Math.min(9, Number(opts.maxImages ?? 4))) : 0;
  const images = [];
  let frames = [];
  let duration = 0;

  if (wantMedia && mediaType === 'video' && videoUrl && opts.enableVideoFrames !== false) {
    const vf = await extractVideoFrames(videoUrl, '', opts.frameCount || 6);
    frames = vf.frames;
    duration = vf.duration;
  }
  const coverLimit = frames.length ? 0 : maxImages;
  for (const u of imgUrls.slice(0, coverLimit)) {
    const dataUrl = await fetchImageAsDataUrl(u, '');
    if (dataUrl) images.push(dataUrl);
  }

  if (!title && !desc && !images.length && !frames.length) {
    throw new Error('抖音链接未能提取到正文（可能触发了验证码或作品已设为私密）');
  }

  const commentNote = (maxComments > 0 && !comments.length)
    ? '抖音评论区受平台动态风控签名（a_bogus）限制，暂未抓到评论，不影响观看视频与文案'
    : '';

  return {
    ok: true,
    platform: 'douyin',
    platformName: '抖音',
    mediaType,
    duration,
    url: finalUrl,
    videoUrl: (!frames.length && mediaType === 'video') ? videoUrl : '',
    title: title || '抖音视频',
    author,
    desc: music ? `${desc}\n（配乐：${music}）` : desc,
    tags,
    stats,
    comments,
    commentNote,
    images,
    frames
  };
}

/* -------------------- 3. B站解析（WBI 签名热评 + 置顶评论 + 楼中楼 + 三层兜底） -------------------- */
async function ensureBiliSession(userCookie = '') {
  const now = Date.now();
  const needRefresh = !biliSessionCache.mixinKey || (now - biliSessionCache.ts > 45 * 60 * 1000);
  if (!needRefresh) {
    return {
      cookie: userCookie || biliSessionCache.cookie,
      mixinKey: biliSessionCache.mixinKey
    };
  }

  let autoCookie = biliSessionCache.cookie;
  if (!userCookie) {
    try {
      const pre = await fetchWithTimeout('https://www.bilibili.com/', {
        headers: { 'User-Agent': UA_DESKTOP, 'Accept-Language': 'zh-CN,zh;q=0.9' }
      }, 8000);
      const sc = pre.headers.getSetCookie ? pre.headers.getSetCookie() : [];
      const joined = sc.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
      if (joined) autoCookie = joined;
    } catch (_) {}
  }

  let mixinKey = biliSessionCache.mixinKey;
  try {
    const nav = await safeJsonFetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: {
        'User-Agent': UA_DESKTOP,
        Referer: 'https://www.bilibili.com/',
        ...(userCookie || autoCookie ? { Cookie: userCookie || autoCookie } : {})
      }
    }, 8000);
    const imgUrl = nav.data?.data?.wbi_img?.img_url || '';
    const subUrl = nav.data?.data?.wbi_img?.sub_url || '';
    const imgKey = imgUrl.slice(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'));
    const subKey = subUrl.slice(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'));
    if (imgKey && subKey) {
      const rawKey = imgKey + subKey;
      mixinKey = BILI_WBI_TAB.map((idx) => rawKey[idx] || '').join('').slice(0, 32);
    }
  } catch (_) {}

  biliSessionCache = {
    cookie: autoCookie,
    mixinKey,
    ts: now
  };
  return {
    cookie: userCookie || autoCookie,
    mixinKey
  };
}

function signBiliWbiParams(params, mixinKey) {
  const curr = Object.assign({}, params, { wts: Math.floor(Date.now() / 1000) });
  const chrFilter = /[!'()*]/g;
  const query = Object.keys(curr)
    .sort()
    .map((key) => {
      const val = String(curr[key] ?? '').replace(chrFilter, '');
      return `${encodeURIComponent(key)}=${encodeURIComponent(val)}`;
    })
    .join('&');
  const wRid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

function formatBiliCommentList(dataObj, ownerMid, maxComments) {
  if (!dataObj || maxComments <= 0) return [];
  const rawItems = [];
  const seenRpid = new Set();

  const pushItem = (r, isTop) => {
    if (!r || typeof r !== 'object') return;
    const id = String(r.rpid_str || r.rpid || '');
    if (id && seenRpid.has(id)) return;
    if (id) seenRpid.add(id);
    rawItems.push({ r, isTop: !!isTop });
  };

  if (dataObj.upper && dataObj.upper.top) pushItem(dataObj.upper.top, true);
  if (Array.isArray(dataObj.top_replies)) {
    for (const tr of dataObj.top_replies) pushItem(tr, true);
  }
  if (Array.isArray(dataObj.replies)) {
    for (const rp of dataObj.replies) pushItem(rp, false);
  }

  const out = [];
  for (const { r, isTop } of rawItems) {
    const msg = cleanCommentText(r?.content?.message || '', 160);
    if (!msg) continue;
    const uname = r?.member?.uname || '网友';
    const isUp = !!(ownerMid && Number(r?.mid) === Number(ownerMid));
    const likes = Number(r?.like || 0);
    const prefix = isTop ? '[置顶] ' : '';
    const upTag = isUp ? '(UP主)' : '';
    const likeTag = likes > 0 ? ` [赞${fmtCount(likes)}]` : '';

    let line = `${prefix}${uname}${upTag}${likeTag}：${msg}`;
    if (Array.isArray(r.replies) && r.replies.length) {
      const subParts = [];
      for (const sr of r.replies.slice(0, 2)) {
        const sm = cleanCommentText(sr?.content?.message || '', 90);
        if (!sm) continue;
        const su = sr?.member?.uname || '网友';
        const sUp = !!(ownerMid && Number(sr?.mid) === Number(ownerMid));
        subParts.push(`↳ ${su}${sUp ? '(UP主)' : ''}：${sm}`);
      }
      if (subParts.length) line += '\n  ' + subParts.join('\n  ');
    }
    out.push(line);
    if (out.length >= maxComments) break;
  }
  return out;
}

async function fetchBiliComments(aid, ownerMid, videoPageUrl, userCookie, maxComments) {
  if (!aid || maxComments <= 0) return [];
  const sess = await ensureBiliSession(userCookie);
  const headers = {
    'User-Agent': UA_DESKTOP,
    Referer: videoPageUrl,
    Origin: 'https://www.bilibili.com',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    ...(sess.cookie ? { Cookie: sess.cookie } : {})
  };

  // 第 1 层：WBI 签名主热评接口（支持置顶 + 热度排序 + 楼中楼）
  if (sess.mixinKey) {
    try {
      const qs = signBiliWbiParams(
        {
          oid: String(aid),
          type: '1',
          mode: '3',
          pagination_str: JSON.stringify({ offset: '' }),
          plat: '1',
          seek_rpid: '',
          web_location: '1315875'
        },
        sess.mixinKey
      );
      const r1 = await safeJsonFetch(`https://api.bilibili.com/x/v2/reply/wbi/main?${qs}`, { headers }, 8000);
      if (r1.data && r1.data.code === 0 && r1.data.data) {
        const list = formatBiliCommentList(r1.data.data, ownerMid, maxComments);
        if (list.length) return list;
      }
    } catch (_) {}
  }

  // 第 2 层：无签名 /x/v2/reply/main 兜底
  try {
    const r2 = await safeJsonFetch(
      `https://api.bilibili.com/x/v2/reply/main?type=1&oid=${aid}&mode=3&next=0&ps=${maxComments}`,
      { headers },
      7000
    );
    if (r2.data && r2.data.code === 0 && r2.data.data) {
      const list = formatBiliCommentList(r2.data.data, ownerMid, maxComments);
      if (list.length) return list;
    }
  } catch (_) {}

  // 第 3 层：旧版 /x/v2/reply 兜底
  try {
    const r3 = await safeJsonFetch(
      `https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=2&ps=${maxComments}`,
      { headers },
      7000
    );
    if (r3.data && r3.data.code === 0 && r3.data.data) {
      const list = formatBiliCommentList(r3.data.data, ownerMid, maxComments);
      if (list.length) return list;
    }
  } catch (_) {}

  return [];
}

async function parseBilibili(rawUrl, opts) {
  const cookies = loadLocalCookies();
  const biliCk = String(opts.biliCookie || cookies.bilibili || '').trim();
  const maxComments = clampMaxComments(opts);

  let finalUrl = rawUrl;
  if (/b23\.tv/i.test(rawUrl)) {
    const r = await fetchWithTimeout(rawUrl, { headers: { 'User-Agent': UA_MOBILE } });
    finalUrl = r.url || rawUrl;
  }

  const bvMatch = finalUrl.match(/BV[0-9A-Za-z]{10}/);
  const avMatch = finalUrl.match(/av(\d+)/i);
  if (!bvMatch && !avMatch) {
    throw new Error('未在 B站 链接中识别到 BV 号或 av 号');
  }

  const bvidInit = bvMatch ? bvMatch[0] : '';
  const aidInit = avMatch ? avMatch[1] : '';
  const videoPageUrl = bvidInit
    ? `https://www.bilibili.com/video/${bvidInit}`
    : `https://www.bilibili.com/video/av${aidInit}`;

  const apiUrl = bvidInit
    ? `https://api.bilibili.com/x/web-interface/view?bvid=${bvidInit}`
    : `https://api.bilibili.com/x/web-interface/view?aid=${aidInit}`;

  const biliHeaders = {
    'User-Agent': UA_DESKTOP,
    Referer: videoPageUrl,
    Origin: 'https://www.bilibili.com',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    ...(biliCk ? { Cookie: biliCk } : {})
  };

  let d = null;
  const apiRes = await safeJsonFetch(apiUrl, { headers: biliHeaders }, 12000);
  if (apiRes.data && apiRes.data.code === 0 && apiRes.data.data) {
    d = apiRes.data.data;
  }

  // API 被 412 / HTML 风控拦截时，自动降级抓 B站视频网页 HTML 解析
  if (!d) {
    const pageCandidates = [
      { url: videoPageUrl, ua: UA_DESKTOP },
      { url: bvidInit ? `https://m.bilibili.com/video/${bvidInit}` : videoPageUrl, ua: UA_MOBILE }
    ];
    for (const cand of pageCandidates) {
      try {
        const pr = await fetchWithTimeout(cand.url, {
          headers: {
            'User-Agent': cand.ua,
            'Accept-Language': 'zh-CN,zh;q=0.9',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            ...(biliCk ? { Cookie: biliCk } : {})
          }
        }, 12000);
        const html = await pr.text();
        const mk = 'window.__INITIAL_STATE__=';
        const idx = html.indexOf(mk);
        if (idx >= 0) {
          const jsStart = html.indexOf('{', idx + mk.length);
          if (jsStart >= 0) {
            const rawJ = extractBalancedJson(html, jsStart);
            try {
              const st = JSON.parse(rawJ);
              if (st && st.videoData && st.videoData.title) {
                d = st.videoData;
                break;
              }
            } catch (_) {}
          }
        }
        const ogT = pickMeta(html, 'og:title').replace(/_哔哩哔哩_bilibili$/i, '').trim();
        const ogD = pickMeta(html, 'description') || pickMeta(html, 'og:description');
        const ogP = pickMeta(html, 'og:image');
        if (ogT) {
          d = {
            bvid: bvidInit,
            aid: Number(aidInit) || 0,
            title: ogT,
            desc: ogD || '',
            pic: ogP || '',
            owner: { name: pickMeta(html, 'author') || '', mid: 0 },
            stat: {},
            duration: 0,
            tname: ''
          };
          break;
        }
      } catch (_) {}
    }
  }

  if (!d) {
    throw new Error('B站接口和网页均暂时拦截了当前请求（HTTP ' + (apiRes.status || '?') + '），请稍后重试或检查网络分流');
  }

  const aid = d.aid || Number(aidInit) || 0;
  const bvid = d.bvid || bvidInit;

  let tags = [];
  let comments = [];

  if (bvid) {
    try {
      const tr = await safeJsonFetch(
        `https://api.bilibili.com/x/tag/archive/tags?bvid=${bvid}`,
        { headers: biliHeaders },
        7000
      );
      if (tr.data && tr.data.code === 0 && Array.isArray(tr.data.data)) {
        tags = tr.data.data.slice(0, 8).map((t) => t.tag_name).filter(Boolean);
      }
    } catch (_) {}
  }

  if (maxComments > 0 && aid) {
    comments = await fetchBiliComments(aid, d.owner?.mid || 0, videoPageUrl, biliCk, maxComments);
  }

  const mins = Math.floor((d.duration || 0) / 60);
  const secs = (d.duration || 0) % 60;
  const durStr = d.duration ? `${mins}分${secs}秒` : '';
  const pages = Array.isArray(d.pages) && d.pages.length > 1
    ? `\n分P目录：${d.pages.slice(0, 8).map((p, i) => `P${i + 1} ${p.part}`).join(' / ')}`
    : '';

  const images = [];
  if (opts.sendImages !== false && d.pic && Number(opts.maxImages ?? 4) > 0) {
    const cover = await fetchImageAsDataUrl(d.pic, 'https://www.bilibili.com/');
    if (cover) images.push(cover);
  }

  const commentNote = (maxComments > 0 && !comments.length)
    ? 'B站未返回热评（可能视频关闭评论，或未登录被限流，可填入 B站小号 Cookie 提升稳定性）'
    : '';

  return {
    ok: true,
    platform: 'bilibili',
    platformName: 'B站',
    mediaType: 'video',
    duration: Number(d.duration || 0),
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : videoPageUrl,
    bvid: bvid || '',
    title: d.title || 'B站视频',
    author: d.owner?.name || '',
    desc: [d.tname ? `分区：${d.tname}` : '', durStr ? `时长：${durStr}` : '', d.desc || '', pages]
      .filter(Boolean)
      .join('\n'),
    tags,
    stats: {
      views: d.stat?.view != null ? fmtCount(d.stat.view) : '',
      likes: d.stat?.like != null ? fmtCount(d.stat.like) : '',
      coins: d.stat?.coin != null ? fmtCount(d.stat.coin) : '',
      collects: d.stat?.favorite != null ? fmtCount(d.stat.favorite) : '',
      comments: d.stat?.reply != null ? fmtCount(d.stat.reply) : ''
    },
    comments,
    commentNote,
    images,
    frames: []
  };
}

/* -------------------- 4. 微信公众号解析 -------------------- */
async function parseWechat(rawUrl, opts) {
  const res = await fetchWithTimeout(rawUrl, {
    headers: {
      'User-Agent': UA_MOBILE,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    }
  });
  const finalUrl = res.url || rawUrl;
  const html = await res.text();

  let title =
    (html.match(/var\s+msg_title\s*=\s*['"]([^'"]+)['"]/)?.[1] || '') ||
    pickMeta(html, 'og:title') ||
    stripTags(html.match(/<h1[^>]*id=["']activity-name["'][^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  title = decodeHtml(title).trim();

  let author =
    (html.match(/var\s+nickname\s*=\s*htmlDecode\(["']([^"']+)["']\)/)?.[1] || '') ||
    pickMeta(html, 'author') ||
    stripTags(html.match(/<a[^>]*id=["']js_name["'][^>]*>([\s\S]*?)<\/a>/i)?.[1] || '');
  author = decodeHtml(author).trim();

  let bodyHtml = '';
  const contentStart = html.search(/<div[^>]*id=["']js_content["'][^>]*>/i);
  if (contentStart >= 0) {
    const slice = html.slice(contentStart, contentStart + 180000);
    const endIdx = slice.search(/<script\b|<div[^>]*id=["']js_tags["']/i);
    bodyHtml = endIdx > 0 ? slice.slice(0, endIdx) : slice;
  }
  let desc = stripTags(bodyHtml);
  if (!desc) desc = pickMeta(html, 'description') || pickMeta(html, 'og:description');
  if (desc.length > 4200) desc = desc.slice(0, 4200) + '\n…（正文较长已截断）';

  const imgCandidates = [];
  const cover = (html.match(/var\s+msg_cdn_url\s*=\s*["']([^"']+)["']/)?.[1] || '') || pickMeta(html, 'og:image');
  if (cover) imgCandidates.push(cover);
  const imgRegex = /data-src=["'](https?:\/\/mmbiz\.qpic\.cn\/[^"']+)["']/gi;
  let m;
  while ((m = imgRegex.exec(bodyHtml)) !== null && imgCandidates.length < 6) {
    if (!imgCandidates.includes(m[1])) imgCandidates.push(m[1]);
  }

  const wantMedia = opts.sendImages !== false;
  const maxImages = wantMedia ? Math.max(0, Math.min(4, Number(opts.maxImages ?? 2))) : 0;
  const images = [];
  for (const u of imgCandidates.slice(0, maxImages)) {
    const dataUrl = await fetchImageAsDataUrl(u, 'https://mp.weixin.qq.com/');
    if (dataUrl) images.push(dataUrl);
  }

  if (!title && !desc) {
    throw new Error('微信公众号文章未提取到正文（可能已被删除或需要验证）');
  }

  return {
    ok: true,
    platform: 'wechat',
    platformName: '微信公众号',
    mediaType: 'article',
    url: finalUrl,
    title: title || '微信公众号文章',
    author,
    desc,
    tags: [],
    stats: {},
    comments: [],
    commentNote: '微信公众号精选留言仅限微信客户端内可见，外部无法抓取',
    images,
    frames: []
  };
}

/* -------------------- 5. 本地 MCP 工具：给 AI 找真实 B站视频与热门分享 -------------------- */
async function mcpSearchBilibili(keyword, limit = 5) {
  const kw = String(keyword || '').trim();
  if (!kw) return '请提供要搜索的关键词';
  const ps = Math.max(1, Math.min(8, Number(limit) || 5));
  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}&page=1&page_size=${ps}`;
  const cookies = loadLocalCookies();
  const sess = await ensureBiliSession(cookies.bilibili || '');

  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': UA_DESKTOP,
      Referer: 'https://search.bilibili.com/',
      ...(sess.cookie ? { Cookie: sess.cookie } : {})
    }
  });
  const txt = await res.text();
  const j = (txt.trim().startsWith('{')) ? JSON.parse(txt) : {};
  const list = j?.data?.result;
  if (!Array.isArray(list) || !list.length) {
    return `未在 B站搜到与“${kw}”相关的视频。`;
  }
  return list
    .slice(0, ps)
    .map((v, idx) => {
      const title = stripTags(v.title || '');
      const bvid = v.bvid || '';
      const link = bvid ? `https://www.bilibili.com/video/${bvid}` : (v.arcurl || '');
      return `${idx + 1}. ${title}\n   UP主：${v.author || '未知'} | 播放：${fmtCount(v.play)} | 时长：${v.duration || ''}\n   真实链接：${link}`;
    })
    .join('\n\n');
}

async function mcpBilibiliHot(limit = 6) {
  const ps = Math.max(1, Math.min(10, Number(limit) || 6));
  const r = await safeJsonFetch(`https://api.bilibili.com/x/web-interface/popular?ps=${ps}&pn=1`, {
    headers: { 'User-Agent': UA_DESKTOP, Referer: 'https://www.bilibili.com/', Accept: 'application/json, text/plain, */*' }
  });
  const j = r.data || {};
  const list = j?.data?.list;
  if (!Array.isArray(list) || !list.length) return '暂时拉取不到 B站热门视频。';
  return list
    .slice(0, ps)
    .map((v, idx) => {
      const link = `https://www.bilibili.com/video/${v.bvid}`;
      const reason = v.rcmd_reason?.content ? `（${v.rcmd_reason.content}）` : '';
      return `${idx + 1}. ${v.title}${reason}\n   UP主：${v.owner?.name || '未知'} | 播放：${fmtCount(v.stat?.view)} | 分区：${v.tname || ''}\n   真实链接：${link}`;
    })
    .join('\n\n');
}

const MCP_TOOLS = [
  {
    name: 'search_bilibili_videos',
    description: '在B站按关键词搜索真实存在的视频，返回标题、UP主、播放量和可直接点开的真实BV链接，适合AI想找某个主题的视频分享给用户时使用。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '要搜索的视频关键词，例如“可爱小猫”“手绘插画教程”“搞笑日常”' },
        limit: { type: 'number', description: '返回条数，默认5条，最多8条' }
      },
      required: ['keyword']
    }
  },
  {
    name: 'get_bilibili_hot',
    description: '获取B站当前热门视频榜单和真实BV链接，适合AI随手逛B站想分享热门有趣视频给用户时使用。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '返回条数，默认6条，最多10条' }
      }
    }
  }
];

async function handleMcpRpc(body) {
  const id = body.id !== undefined ? body.id : null;
  const method = body.method || '';

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'xiaqing-termux-local-mcp', version: VERSION }
      }
    };
  }
  if (method === 'notifications/initialized' || method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }
  if (method === 'tools/call') {
    const name = body.params?.name || '';
    const args = body.params?.arguments || {};
    let text = '';
    try {
      if (name === 'search_bilibili_videos') {
        text = await mcpSearchBilibili(args.keyword, args.limit);
      } else if (name === 'get_bilibili_hot') {
        text = await mcpBilibiliHot(args.limit);
      } else {
        return { jsonrpc: '2.0', id, error: { code: -32601, message: '未知工具: ' + name } };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text }] }
      };
    } catch (e) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: '调用失败：' + (e && e.message ? e.message : String(e)) }]
        }
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
}

/* -------------------- 统一 HTTP 服务 -------------------- */
async function handleParse(body) {
  const cleanUrl = extractUrlFromText(body.url || '');
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    return { ok: false, error: '未提供有效链接' };
  }
  const platform = detectPlatform(cleanUrl);
  if (platform === 'xhs') return await parseXhs(cleanUrl, body);
  if (platform === 'douyin') return await parseDouyin(cleanUrl, body);
  if (platform === 'bilibili') return await parseBilibili(cleanUrl, body);
  if (platform === 'wechat') return await parseWechat(cleanUrl, body);
  return { ok: false, error: '暂不支持该域名：' + cleanUrl };
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCors(res, req);
    res.writeHead(204);
    res.end();
    return;
  }

  const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && (pathname === '/health' || pathname === '/')) {
    const ck = loadLocalCookies();
    return sendJson(res, 200, {
      ok: true,
      service: 'xq-cn-link-server',
      version: VERSION,
      platforms: ['xhs', 'douyin', 'bilibili', 'wechat'],
      mcpUrl: `http://${HOST}:${PORT}/mcp`,
      mcpProxyUrl: `http://${HOST}:${PORT}/mcp-proxy?url=`,
      videoProcessUrl: `http://${HOST}:${PORT}/video-process`,
      hasFfmpeg: HAS_FFMPEG,
      hasXhsCookie: !!ck.xhs,
      hasDouyinCookie: !!ck.douyin,
      hasBiliCookie: !!ck.bilibili
    });
  }

  // 本机保存小号 Cookie（仅存手机 ~/xhs-cookies.json）
  if (req.method === 'POST' && pathname === '/cookies') {
    try {
      const body = await readJsonBody(req);
      const saved = saveLocalCookies(body);
      biliSessionCache.ts = 0; // 更新 Cookie 后刷新 B站会话缓存
      return sendJson(res, 200, {
        ok: true,
        hasXhsCookie: !!saved.xhs,
        hasDouyinCookie: !!saved.douyin,
        hasBiliCookie: !!saved.bilibili
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e && e.message ? e.message : '保存失败' });
    }
  }

  // 本地 MCP 入口（直接填 http://127.0.0.1:8787/mcp 到「MCP 连接」）
  if (req.method === 'POST' && pathname === '/mcp') {
    try {
      const body = await readJsonBody(req);
      const out = await handleMcpRpc(body);
      return sendJson(res, 200, out);
    } catch (e) {
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
  }

  // 万能远程 MCP 跨域中转：http://127.0.0.1:8787/mcp-proxy?url=https://mcp.tavily.com/mcp/
  if (pathname === '/mcp-proxy') {
    const rawQs = String(req.url || '').split('?').slice(1).join('?');
    let targetUrl = '';
    if (/^url=/i.test(rawQs)) {
      const rawVal = rawQs.slice(4);
      targetUrl = /^https?%3A/i.test(rawVal) ? decodeURIComponent(rawVal) : rawVal;
    } else {
      targetUrl = urlObj.searchParams.get('url') || '';
    }
    targetUrl = String(targetUrl || '').trim();
    if (!/^https?:\/\//i.test(targetUrl)) {
      return sendJson(res, 400, { ok: false, error: '请在 ?url= 后填写有效的 http/https 远程 MCP 地址' });
    }
    if (new RegExp(`^https?:\/\/(?:127\.0\.0\.1|localhost):${PORT}\/mcp-proxy`, 'i').test(targetUrl)) {
      return sendJson(res, 400, { ok: false, error: '禁止中转循环调用自身' });
    }

    try {
      const chunks = [];
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        for await (const ch of req) {
          chunks.push(ch);
        }
      }
      const rawBody = chunks.length ? Buffer.concat(chunks) : undefined;

      const fwdHeaders = {};
      const skipHeaders = new Set([
        'host', 'origin', 'referer', 'connection', 'content-length',
        'accept-encoding', 'transfer-encoding', 'keep-alive', 'upgrade'
      ]);
      for (const [k, v] of Object.entries(req.headers || {})) {
        const lk = k.toLowerCase();
        if (skipHeaders.has(lk) || lk.startsWith('sec-')) continue;
        if (v !== undefined) fwdHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
      }
      if (!fwdHeaders['user-agent'] && !fwdHeaders['User-Agent']) {
        fwdHeaders['User-Agent'] = UA_DESKTOP;
      }

      const ctrl = new AbortController();
      const timeoutMs = req.method === 'GET' ? 60000 : 30000;
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      req.on('close', () => { try { ctrl.abort(); } catch (_) {} });

      let upstream;
      try {
        upstream = await fetch(targetUrl, {
          method: req.method,
          headers: fwdHeaders,
          body: rawBody,
          redirect: 'follow',
          signal: ctrl.signal
        });
      } finally {
        clearTimeout(timer);
      }

      setCors(res, req);
      const outHeaders = {};
      const ct = upstream.headers.get('content-type');
      const sid = upstream.headers.get('mcp-session-id');
      if (ct) outHeaders['Content-Type'] = ct;
      if (sid) outHeaders['Mcp-Session-Id'] = sid;
      if (ct && ct.toLowerCase().includes('text/event-stream')) {
        outHeaders['Cache-Control'] = 'no-cache';
      }

      res.writeHead(upstream.status, outHeaders);
      if (upstream.body) {
        for await (const chunk of upstream.body) {
          if (!res.writableEnded) res.write(chunk);
        }
      }
      if (!res.writableEnded) res.end();
      return;
    } catch (e) {
      if (!res.headersSent) {
        return sendJson(res, 502, { ok: false, error: 'MCP 中转失败：' + (e && e.message ? e.message : String(e)) });
      }
      try { res.end(); } catch (_) {}
      return;
    }
  }

  // 支持 Range 分段加载的媒体流代理
  if (req.method === 'GET' && pathname === '/media') {
    const target = urlObj.searchParams.get('url') || '';
    if (!/^https?:\/\//i.test(target)) {
      return sendJson(res, 400, { ok: false, error: '无效媒体链接' });
    }
    try {
      const headers = { 'User-Agent': UA_MOBILE };
      if (req.headers.range) headers.Range = req.headers.range;
      if (/xhscdn|xiaohongshu/i.test(target)) headers.Referer = 'https://www.xiaohongshu.com/';
      else if (/bilibili|hdslb/i.test(target)) headers.Referer = 'https://www.bilibili.com/';

      const upstream = await fetchWithTimeout(target, { headers }, 25000);
      setCors(res);
      const outHeaders = {
        'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes'
      };
      const cr = upstream.headers.get('content-range');
      const cl = upstream.headers.get('content-length');
      if (cr) outHeaders['Content-Range'] = cr;
      if (cl) outHeaders['Content-Length'] = cl;

      res.writeHead(upstream.status, outHeaders);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
      return;
    } catch (e) {
      return sendJson(res, 502, { ok: false, error: e && e.message ? e.message : '媒体代理失败' });
    }
  }

  if (req.method === 'POST' && (pathname === '/parse-any' || pathname === '/parse')) {
    try {
      const body = await readJsonBody(req);
      const result = await handleParse(body);
      return sendJson(res, result.ok ? 200 : 400, result);
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    }
  }


  // ==================== 本地视频抽帧 + 32kbps MP3 音轨压缩（供发视频扩展调用，零 base64 上传膨胀） ====================
  if (req.method === 'POST' && pathname === '/video-process') {
    if (!HAS_FFMPEG) {
      return sendJson(res, 501, { ok: false, error: '未检测到 ffmpeg，请先在 Termux 执行 pkg install ffmpeg' });
    }
    const maxFrames = Math.min(12, Math.max(1, Number(urlObj.searchParams.get('frames')) || 6));
    const maxWidth = Math.min(1280, Math.max(240, Number(urlObj.searchParams.get('maxWidth')) || 768));
    const wantAudio = urlObj.searchParams.get('audio') !== '0';
    const maxAudioSec = Math.min(300, Math.max(10, Number(urlObj.searchParams.get('maxAudioSec')) || 180));
    const audioBitrate = /^[1-9]\d{1,2}k$/i.test(urlObj.searchParams.get('audioBitrate') || '')
      ? urlObj.searchParams.get('audioBitrate')
      : '32k';
    const tmpDir = path.join(os.tmpdir(), `xq-vid-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    const vidPath = path.join(tmpDir, 'input.mp4');
    const audPath = path.join(tmpDir, 'audio.mp3');

    try {
      fs.mkdirSync(tmpDir, { recursive: true });
      // 流式落盘，绝不把大视频整块拼进 Node 内存
      await new Promise((resolve, reject) => {
        let total = 0;
        const maxBytes = 250 * 1024 * 1024;
        const ws = fs.createWriteStream(vidPath);
        req.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            ws.destroy();
            req.destroy();
            reject(new Error('视频超过 250MB 安全上限'));
          }
        });
        req.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        req.pipe(ws);
      });

      const stat = fs.statSync(vidPath);
      if (!stat.size) {
        return sendJson(res, 400, { ok: false, error: '收到空视频文件' });
      }

      // 获取视频时长
      const probe = await execFileAsync('ffmpeg', ['-i', vidPath], { timeout: 10000 }).catch((e) => e);
      const stderrTxt = String((probe && probe.stderr) || '');
      const durMatch = stderrTxt.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
      const durSec = durMatch
        ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
        : 0;
      const hasAudioStream = /Stream\s+#\d+:\d+.*Audio:/i.test(stderrTxt);

      // 均匀抽取 JPEG 关键帧
      const frames = [];
      for (let i = 0; i < maxFrames; i++) {
        const frac = maxFrames === 1 ? 0.1 : (i + 0.5) / maxFrames;
        const ts = durSec > 0.3 ? Math.max(0, Math.min(durSec - 0.1, durSec * frac)) : 0;
        const outImg = path.join(tmpDir, `frame_${i}.jpg`);
        try {
          await execFileAsync('ffmpeg', [
            '-ss', ts.toFixed(2),
            '-i', vidPath,
            '-frames:v', '1',
            '-vf', `scale='min(${maxWidth},iw)':-2`,
            '-q:v', '5',
            '-y', outImg
          ], { timeout: 12000 });
          if (fs.existsSync(outImg)) {
            const buf = fs.readFileSync(outImg);
            if (buf.length > 0) frames.push('data:image/jpeg;base64,' + buf.toString('base64'));
          }
        } catch (_) {}
      }

      // 压缩音轨为 32kbps 单声道 MP3（比 WAV 小约 8 倍）
      let audioB64 = '';
      let audioBytes = 0;
      if (wantAudio && hasAudioStream) {
        try {
          await execFileAsync('ffmpeg', [
            '-i', vidPath,
            '-vn',
            '-ac', '1',
            '-ar', '16000',
            '-b:a', audioBitrate,
            '-t', String(maxAudioSec),
            '-y', audPath
          ], { timeout: 25000 });
          if (fs.existsSync(audPath)) {
            const abuf = fs.readFileSync(audPath);
            if (abuf.length > 0) {
              audioBytes = abuf.length;
              audioB64 = abuf.toString('base64');
            }
          }
        } catch (_) {}
      }

      if (!frames.length && !audioB64) {
        return sendJson(res, 500, { ok: false, error: 'ffmpeg 未能解析出画面或音轨' });
      }

      return sendJson(res, 200, {
        ok: true,
        durSec,
        frames,
        audioMime: audioB64 ? 'audio/mp3' : '',
        audioB64,
        audioBytes,
        audioBitrate
      });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  sendJson(res, 404, { ok: false, error: 'Not Found' });
});

checkFfmpeg().then(() => {
  server.listen(PORT, HOST, () => {
    const ck = loadLocalCookies();
    console.log('');
    console.log(`✅ 夏青Phone 国内链接全家桶 + 本地 MCP 已启动：http://${HOST}:${PORT}`);
    console.log(`   直读平台：小红书 / 抖音 / B站 / 微信公众号（v${VERSION} · 评论区增强版）`);
    console.log(`   本地 MCP 地址：http://${HOST}:${PORT}/mcp（B站搜真视频 + 热门榜）`);
    console.log(`   万能 MCP 中转：http://${HOST}:${PORT}/mcp-proxy?url=<远程MCP地址>`);
    console.log(`   小号 Cookie：小红书 ${ck.xhs ? '已配置' : '未配置'} | 抖音 ${ck.douyin ? '已配置' : '未配置'} | B站 ${ck.bilibili ? '已配置' : '未配置'}`);
    console.log(`   视频抽帧+音轨压缩 (ffmpeg)：${HAS_FFMPEG ? '已就绪（POST /video-process）' : '未检测到（自动用浏览器端抽帧）'}`);
    console.log('');
  });
});