#!/usr/bin/env node
/**
 * 抓「爱在黎明前_王语晨」（微博 uid 7730075207）指定日期的公演直拍（fo）元数据
 * → 打印清单（曲目 / 时长 / 直链 / 封面），供 stage.html「全景 FO」入口整理成 site/data/stage-focus.js。
 *
 * 为什么用 PC 接口：m.weibo.cn 那份 Cookie 只认 .weibo.cn 域，站长给的多是 weibo.com 的登录态；
 * `weibo.com/ajax/statuses/mymblog` 认 .weibo.com 的 SUB/SUBP，而且一次就返回 20 条带 media_info。
 *
 * Cookie 来源（依次，哪个能用用哪个）：
 *   1) 环境变量 WEIBO_COOKIE
 *   2) 本地 private-data/weibo-cookie.txt
 *   3) Cloudflare KV：GET /api/_secret/weibo-cookie（需 x-gh-token，值取 scraper/.env 的 GH_TOKEN）
 *
 * 用法：
 *   node scripts/fetch-stage-focus.mjs                      # 默认 11-28,11-29 两天
 *   DAYS=11-28 node scripts/fetch-stage-focus.mjs           # 只看一天
 *   PAGES=2 node scripts/fetch-stage-focus.mjs              # 翻页深度（默认 2 页 = 40 条）
 *   DRY=1 …                                                 # 只打印不写文件
 *   OUT=site/data/stage-focus.js …                          # 指定输出（默认不写，只打印）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const LOCAL_COOKIE = resolve(ROOT, 'private-data/weibo-cookie.txt');

const UID = process.env.UID_WB || '7730075207';
const DAYS = (process.env.DAYS || '11-28,11-29').split(',').map((s) => s.trim()).filter(Boolean);
const PAGES = Number(process.env.PAGES || 2);
const DRY = process.env.DRY === '1';
const OUT = process.env.OUT || '';
const WORKER = (process.env.WORKER_URL || 'https://idol.wyc0518.cc').replace(/\/$/, '');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const log = (...a) => console.log('[stage-focus]', ...a);

/* ---------- 列表 ---------- */
async function fetchPage(cookie, page) {
  const u = `https://weibo.com/ajax/statuses/mymblog?uid=${UID}&page=${page}&feature=0`;
  const r = await fetch(u, {
    headers: {
      'user-agent': UA,
      cookie,
      referer: `https://weibo.com/u/${UID}`,
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/plain, */*',
    },
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch (e) { throw new Error('非 JSON（' + r.status + '）：' + t.slice(0, 120)); }
  if (!j || !j.data || !Array.isArray(j.data.list)) throw new Error('接口结构异常：' + t.slice(0, 160));
  return j.data.list;
}

function bj(createdAt) {
  // "Sat Nov 28 20:12:04 +0800 2026" → { day: '11-28', time: '20:12', full: '2026-11-28 20:12' }
  const m = /^\w{3} (\w{3}) (\d{2}) (\d{2}:\d{2}):\d{2} \+\d{4} (\d{4})$/.exec(String(createdAt || ''));
  if (!m) return { day: '', time: '', full: '' };
  const MM = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' }[m[1]] || '';
  return { day: `${MM}-${m[2]}`, time: m[3], full: `${m[4]}-${MM}-${m[2]} ${m[3]}` };
}

function songOf(mb) {
  const mi = (mb.page_info || {}).media_info || {};
  // next_title 形如：#王语晨[超话]#\n20261128\n王语晨年度MVP公演《在人间凑数的日子》\n赤月\n@…
  const lines = String(mi.next_title || '').split('\n').map((s) => s.trim()).filter(Boolean);
  for (const l of lines) {
    if (l.startsWith('#') || l.startsWith('@') || /公演/.test(l)) continue;
    // 跳过纯日期行（含数学粗体数字 𝟐𝟎𝟐𝟔𝟏𝟏𝟐𝟖 这类）：必须含中文或英文字母才算曲名
    if (!/[A-Za-z\u4e00-\u9fa5]/.test(l)) continue;
    return l.replace(/@.*$/, '').trim();
  }
  return '';
}

/* ---------- 主流程 ---------- */
const cands = [];
if (process.env.WEIBO_COOKIE && process.env.WEIBO_COOKIE.trim()) cands.push(['env', process.env.WEIBO_COOKIE.trim()]);
if (existsSync(LOCAL_COOKIE)) {
  const c = readFileSync(LOCAL_COOKIE, 'utf8').trim();
  if (c) cands.push(['local', c]);
}
{
  let tok = process.env.GH_TOKEN || '';
  if (!tok && existsSync(resolve(ROOT, 'scraper/.env'))) {
    const m = readFileSync(resolve(ROOT, 'scraper/.env'), 'utf8').match(/^GH_TOKEN=(.*)$/m);
    if (m) tok = m[1].trim().replace(/^["']|["']$/g, '');
  }
  if (tok) {
    try {
      const r = await fetch(WORKER + '/api/_secret/weibo-cookie', { headers: { 'x-gh-token': tok, 'user-agent': UA } });
      if (r.ok) {
        const j = await r.json().catch(() => ({}));
        if (j && j.cookie) cands.push(['kv', j.cookie]);
      }
    } catch (e) { log('KV 取 Cookie 异常', e && e.message); }
  }
}

let list = null, from = '';
for (const [name, ck] of cands) {
  try { list = await fetchPage(ck, 1); from = name; break; } catch (e) { log(`Cookie 不可用：${name} —— ${String(e.message).slice(0, 80)}`); }
}
if (!list) { console.error('没有可用 Cookie：更新 private-data/weibo-cookie.txt 或 KV 的 WEIBO_COOKIE'); process.exit(2); }
log(`Cookie 可用：${from}；首页 ${list.length} 条`);

const all = list.slice();
for (let p = 2; p <= PAGES; p++) {
  try { const more = await fetchPage(cands.find((c) => c[0] === from)[1], p); all.push(...more); } catch (e) { log('第 ' + p + ' 页失败：' + e.message); }
}

const items = [];
for (const mb of all) {
  const d = bj(mb.created_at);
  if (!DAYS.includes(d.day)) continue;
  const pi = mb.page_info || {};
  const mi = pi.media_info || {};
  if (pi.object_type !== 'video' && pi.type !== '11') continue;   // 只要视频（type 5 也可能是视频，用 object_type 判）
  const urls = [mi.mp4_720p_mp4, mi.stream_url_hd, mi.stream_url].filter(Boolean);
  items.push({
    id: mb.mblogid, day: d.day, time: d.time, at: d.full,
    song: songOf(mb), dur: Number(mi.duration || 0),
    orientation: mi.video_orientation || '',
    link: `https://weibo.com/${UID}/${mb.mblogid}`,
    poster: (mi.page_pic && mi.page_pic.url) || '',
    url720: mi.mp4_720p_mp4 || '', urlhd: mi.stream_url_hd || '',
  });
}
items.sort((a, b) => (a.at < b.at ? -1 : 1));

log(`命中 ${DAYS.join('/')} 共 ${items.length} 条，总时长 ${Math.round(items.reduce((s, x) => s + x.dur, 0) / 60)} 分钟`);
for (const it of items) {
  console.log(`${it.day} ${it.time}  ${String(it.dur).padStart(4)}s  ${it.song || '(未解析)'}  ${it.id}`);
  if (it.url720) console.log('   720p: ' + it.url720.slice(0, 120));
}

if (!DRY && OUT) {
  const payload = { at: new Date().toISOString().slice(0, 10), account: '爱在黎明前_王语晨', days: DAYS, items };
  writeFileSync(OUT, '/* 自动生成：scripts/fetch-stage-focus.mjs —— 只有曲目/时长/链接，无访客信息 */\nwindow.__STAGE_FOCUS__ = ' + JSON.stringify(payload, null, 1) + ';\n', 'utf8');
  log('已写入', OUT);
}
