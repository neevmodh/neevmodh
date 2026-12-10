// Draws assets/live.svg: a live record of GitHub activity for the profile README.
// Run by .github/workflows/live.yml every 2 hours; the result is pushed to the `live` branch.
//
// The contribution calendar and total come from the public profile page, so they always
// match what a visitor sees. Commits / PRs / reviews / issues / repos / followers come
// from GraphQL (GITHUB_TOKEN). Recent activity comes from the public events API.
// Usage: node scripts/live.mjs <out-dir>
import { mkdirSync, writeFileSync } from 'node:fs';

const USER = 'neevmodh';
const OUT = process.argv[2] || 'out';
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const UA = { 'User-Agent': `${USER}-profile-readme` };

const FG = '#eceae4', MUTED = '#8a8a8f', DIM = '#5c5c63', LINE = '#1f1f23', ACC = '#c8ff3e';
const SANS = "Inter, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";
const LEVEL = ['#141417', '#2f3d10', '#5a7a17', '#93c026', ACC];
const KIND = { push: ACC, pr: '#a78bfa', review: '#60a5fa', issue: '#34d399', comment: '#8a8a8f', create: FG, release: '#fbbf24', fork: '#8a8a8f' };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n) => Number(n).toLocaleString('en-US');

async function calendar() {
  const res = await fetch(`https://github.com/users/${USER}/contributions`, { headers: UA });
  if (!res.ok) throw new Error(`calendar HTTP ${res.status}`);
  const html = await res.text();
  const counts = new Map();
  for (const m of html.matchAll(/for="(contribution-day-component-\d+-\d+)"[^>]*>\s*(No|\d+) contributions? on/g)) counts.set(m[1], m[2] === 'No' ? 0 : Number(m[2]));
  const days = [];
  for (const tag of html.match(/<td[^>]*ContributionCalendar-day[^>]*>/g) || []) {
    const id = /id="(contribution-day-component-(\d+)-(\d+))"/.exec(tag);
    const date = /data-date="([\d-]+)"/.exec(tag);
    if (!id || !date) continue;
    days.push({ date: date[1], count: counts.get(id[1]) ?? 0, level: Number(/data-level="(\d)"/.exec(tag)?.[1] || 0) });
  }
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  if (days.length < 300) throw new Error(`calendar parse found only ${days.length} days`);
  const heading = Number((/([\d,]+)\s+contributions?\s+in the last year/.exec(html)?.[1] || '').replace(/,/g, ''));
  return { days, total: heading || days.reduce((a, d) => a + d.count, 0) };
}

async function profile() {
  if (!token) return null;
  const query = `query($login:String!){ user(login:$login){ followers{totalCount}
    repositories(ownerAffiliations:OWNER, privacy:PUBLIC, isFork:false){ totalCount }
    contributionsCollection{ totalCommitContributions totalPullRequestContributions totalIssueContributions totalPullRequestReviewContributions } } }`;
  const res = await fetch('https://api.github.com/graphql', { method: 'POST', headers: { ...UA, Authorization: `bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { login: USER } }) });
  const j = await res.json();
  if (!j.data?.user) throw new Error(JSON.stringify(j.errors || j).slice(0, 200));
  const u = j.data.user, c = u.contributionsCollection;
  return { followers: u.followers.totalCount, repos: u.repositories.totalCount, commits: c.totalCommitContributions, prs: c.totalPullRequestContributions, issues: c.totalIssueContributions, reviews: c.totalPullRequestReviewContributions };
}

/** public events -> grouped lines: "merged 12 PRs in haanji-voice", "pushed 69 times to ..." */
async function activity(max = 5) {
  const headers = { ...UA, Accept: 'application/vnd.github+json', ...(token ? { Authorization: `bearer ${token}` } : {}) };
  const res = await fetch(`https://api.github.com/users/${USER}/events/public?per_page=100`, { headers });
  if (!res.ok) throw new Error(`events HTTP ${res.status}`);
  const events = (await res.json()).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const groups = new Map(), seenPr = new Set();
  for (const e of events) {
    const repo = (e.repo?.name || '').replace(new RegExp(`^${USER}/`), '');
    const p = e.payload || {};
    let kind = null, verb = null, ref = null;
    if (e.type === 'PushEvent' || (e.type === 'CreateEvent' && p.ref_type === 'branch')) { kind = 'push'; verb = 'push'; }
    else if (e.type === 'CreateEvent' && p.ref_type === 'repository') { kind = 'create'; verb = 'create'; }
    else if (e.type === 'PullRequestEvent') {
      const n = p.number ?? p.pull_request?.number;
      if (seenPr.has(`${repo}#${n}`)) continue;
      seenPr.add(`${repo}#${n}`);
      kind = 'pr'; ref = n; verb = p.action === 'closed' ? (p.pull_request?.merged ? 'merged' : 'closed') : p.action;
    }
    else if (e.type === 'PullRequestReviewEvent') { kind = 'review'; verb = 'reviewed'; }
    else if (e.type === 'IssuesEvent') { kind = 'issue'; verb = p.action; ref = p.issue?.number; }
    else if (e.type === 'IssueCommentEvent') { kind = 'comment'; verb = 'commented'; }
    else if (e.type === 'ReleaseEvent') { kind = 'release'; verb = 'released'; ref = p.release?.tag_name; }
    else if (e.type === 'PublicEvent') { kind = 'create'; verb = 'open-sourced'; }
    if (!kind) continue;
    const key = `${kind}|${verb}|${repo}`;
    const g = groups.get(key) || { kind, verb, repo, at: e.created_at, n: 0, refs: [] };
    g.n++; if (ref != null && g.refs.length < 1) g.refs.push(ref);
    groups.set(key, g);
  }
  const pl = (n, one, many) => (n === 1 ? one : many);
  return [...groups.values()].slice(0, max).map((g) => {
    let what;
    if (g.kind === 'push') what = g.n === 1 ? `pushed to ${g.repo}` : `pushed ${g.n} times to ${g.repo}`;
    else if (g.kind === 'pr') what = g.n === 1 ? `${g.verb} PR #${g.refs[0]} in ${g.repo}` : `${g.verb} ${g.n} PRs in ${g.repo}`;
    else if (g.kind === 'review') what = `reviewed ${g.n} ${pl(g.n, 'PR', 'PRs')} in ${g.repo}`;
    else if (g.kind === 'issue') what = g.n === 1 ? `${g.verb} issue #${g.refs[0]} in ${g.repo}` : `${g.verb} ${g.n} issues in ${g.repo}`;
    else if (g.kind === 'comment') what = `left ${g.n} ${pl(g.n, 'comment', 'comments')} in ${g.repo}`;
    else if (g.kind === 'release') what = `released ${g.refs[0]} of ${g.repo}`;
    else what = g.verb === 'open-sourced' ? `open-sourced ${g.repo}` : `created ${g.repo}`;
    return { kind: g.kind, what, at: g.at };
  });
}

function streaks(days) {
  const c = days.map((d) => d.count);
  let longest = 0, run = 0, best = 0;
  for (const n of c) { run = n > 0 ? run + 1 : 0; longest = Math.max(longest, run); best = Math.max(best, n); }
  let i = c.length - 1;
  if (i >= 0 && c[i] === 0) i--; // nothing yet today: the streak still counts through yesterday
  let current = 0;
  while (i >= 0 && c[i] > 0) { current++; i--; }
  return { today: c[c.length - 1] ?? 0, current, longest, best };
}

function since(iso, now) {
  const m = (now - new Date(iso).getTime()) / 60000;
  if (m < 60) return `${Math.max(1, Math.round(m))}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function render({ cal, prof, acts, now }) {
  const VW = 1280, VH = 600, X = 48;
  const st = streaks(cal.days);
  const stamp = new Date(now).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  let s = '';

  // header
  s += `<circle cx="${X + 5}" cy="58" r="5" fill="${ACC}" class="ping"/><circle cx="${X + 5}" cy="58" r="5" fill="${ACC}"/>`;
  s += `<text x="${X + 22}" y="62.5" font-family="${MONO}" font-size="13" letter-spacing="2.4" fill="${FG}">LIVE RECORD <tspan fill="${MUTED}">/ GITHUB.COM/${USER.toUpperCase()}</tspan></text>`;
  s += `<text x="${VW - X}" y="62.5" text-anchor="end" font-family="${MONO}" font-size="12" letter-spacing="1.8" fill="${MUTED}">UPDATED ${esc(stamp.toUpperCase())} IST · EVERY 2 HOURS</text>`;
  s += `<line x1="${X}" x2="${VW - X}" y1="86" y2="86" stroke="${LINE}"/>`;

  // column 1: the year in contributions + breakdown
  s += `<g class="up" style="animation-delay:.1s"><text x="${X - 4}" y="186" font-family="${SANS}" font-size="96" font-weight="600" letter-spacing="-5" fill="${FG}">${fmt(cal.total)}</text>`;
  s += `<text x="${X}" y="220" font-family="${SANS}" font-size="17" fill="${MUTED}">contributions in the last year</text></g>`;
  const cells = prof ? [['commits', prof.commits], ['pull requests', prof.prs], ['reviews', prof.reviews], ['issues', prof.issues], ['public repos', prof.repos], ['followers', prof.followers]] : [];
  cells.forEach(([label, v], i) => {
    const x = X + (i % 3) * 132, y = 282 + Math.floor(i / 3) * 62;
    s += `<g class="up" style="animation-delay:${(0.2 + i * 0.06).toFixed(2)}s"><text x="${x}" y="${y}" font-family="${SANS}" font-size="28" font-weight="500" letter-spacing="-1" fill="${FG}">${fmt(v)}</text>`;
    s += `<text x="${x}" y="${y + 20}" font-family="${MONO}" font-size="10.5" letter-spacing="1.4" fill="${MUTED}">${esc(label.toUpperCase())}</text></g>`;
  });

  // column 2: streak tiles
  const tiles = [['current streak', st.current, st.current === 1 ? 'day' : 'days', true], ['longest streak', st.longest, 'days'], ['today', st.today, st.today === 1 ? 'contribution' : 'contributions'], ['best day', st.best, 'contributions']];
  tiles.forEach(([label, v, unit, hot], i) => {
    const x = 486 + (i % 2) * 182, y = 112 + Math.floor(i / 2) * 126;
    s += `<g class="up" style="animation-delay:${(0.3 + i * 0.07).toFixed(2)}s"><rect x="${x + 0.5}" y="${y + 0.5}" width="171" height="113" rx="14" fill="${hot ? ACC : '#0b0b0d'}" fill-opacity="${hot ? 0.08 : 1}" stroke="${hot ? ACC : '#24242a'}" stroke-opacity="${hot ? 0.5 : 1}"/>`;
    s += `<text x="${x + 18}" y="${y + 30}" font-family="${MONO}" font-size="10.5" letter-spacing="1.4" fill="${hot ? ACC : MUTED}">${esc(label.toUpperCase())}</text>`;
    s += `<text x="${x + 16}" y="${y + 80}" font-family="${SANS}" font-size="44" font-weight="600" letter-spacing="-2" fill="${FG}">${fmt(v)}</text>`;
    s += `<text x="${x + 18}" y="${y + 100}" font-family="${MONO}" font-size="10.5" letter-spacing="1" fill="${DIM}">${esc(unit)}</text></g>`;
  });

  // column 3: recent activity
  const ax = 880;
  s += `<text x="${ax}" y="128" font-family="${MONO}" font-size="10.5" letter-spacing="1.4" fill="${MUTED}">RECENT ACTIVITY</text>`;
  acts.forEach((a, i) => {
    const y = 168 + i * 42;
    s += `<g class="up" style="animation-delay:${(0.4 + i * 0.07).toFixed(2)}s"><circle cx="${ax + 4}" cy="${y - 5}" r="4" fill="${KIND[a.kind] || FG}"/>`;
    s += `<text x="${ax + 20}" y="${y}" font-family="${SANS}" font-size="15.5" fill="${FG}">${esc(clip(a.what, 34))}</text>`;
    s += `<text x="${VW - X}" y="${y}" text-anchor="end" font-family="${MONO}" font-size="11" fill="${DIM}">${since(a.at, now)}</text>`;
    s += `<line x1="${ax}" x2="${VW - X}" y1="${y + 17}" y2="${y + 17}" stroke="${LINE}"/></g>`;
  });

  // heatmap, newest column on the right
  const first = new Date(`${cal.days[0].date}T00:00:00Z`).getUTCDay();
  const weeks = Math.ceil((cal.days.length + first) / 7);
  const gap = 4, cell = Math.floor((VW - 2 * X - (weeks - 1) * gap) / weeks), hy = 410;
  const hw = weeks * (cell + gap) - gap, hx = X + Math.floor((VW - 2 * X - hw) / 2);
  let lastMonth = -1, months = '', grid = '';
  cal.days.forEach((d, i) => {
    const slot = i + first, col = Math.floor(slot / 7), row = slot % 7;
    const x = hx + col * (cell + gap), y = hy + row * (cell + gap);
    const m = Number(d.date.slice(5, 7));
    if (row === 0 && m !== lastMonth && col < weeks - 2) { months += `<text x="${x}" y="${hy - 10}" font-family="${MONO}" font-size="10.5" letter-spacing="1" fill="${DIM}">${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][m - 1]}</text>`; lastMonth = m; }
    const last = i === cal.days.length - 1;
    grid += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3" fill="${LEVEL[d.level] || LEVEL[0]}" class="h" style="animation-delay:${(0.3 + col * 0.018).toFixed(3)}s"${last ? ` stroke="${ACC}" stroke-width="1.5"` : ''}><title>${esc(d.date)}: ${d.count}</title></rect>`;
  });
  s += months + grid;
  const lx = VW - X - 5 * 16 - 70;
  s += `<text x="${lx - 10}" y="${VH - 20}" text-anchor="end" font-family="${MONO}" font-size="10.5" fill="${DIM}">LESS</text>`;
  LEVEL.forEach((c, i) => { s += `<rect x="${lx + i * 16}" y="${VH - 30}" width="12" height="12" rx="2.5" fill="${c}"/>`; });
  s += `<text x="${lx + 5 * 16 + 4}" y="${VH - 20}" font-family="${MONO}" font-size="10.5" fill="${DIM}">MORE</text>`;
  s += `<text x="${X}" y="${VH - 20}" font-family="${MONO}" font-size="10.5" letter-spacing="1" fill="${DIM}">LAST 12 MONTHS · OUTLINED SQUARE = TODAY</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${VW}" height="${VH}" viewBox="0 0 ${VW} ${VH}" role="img" aria-label="${fmt(cal.total)} GitHub contributions in the last year; current streak ${st.current} days">
<title>Live GitHub record: ${fmt(cal.total)} contributions in the last year</title>
<style>
  .up { opacity: 0; animation: up .9s cubic-bezier(.2,.7,.2,1) forwards; }
  @keyframes up { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
  .h { opacity: 0; animation: h .5s ease-out forwards; }
  @keyframes h { to { opacity: 1; } }
  .ping { transform-box: fill-box; transform-origin: center; animation: ping 2s ease-out infinite; }
  @keyframes ping { from { transform: scale(1); opacity: .7; } to { transform: scale(3.2); opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .up, .h { animation: none; opacity: 1; } .ping { animation: none; } }
</style>
<rect x="0.5" y="0.5" width="${VW - 1}" height="${VH - 1}" rx="17.5" fill="#000" stroke="${LINE}"/>
${s}
</svg>
`;
}

const now = Date.now();
const cal = await calendar();
let prof = null, acts = [];
try { prof = await profile(); } catch (e) { console.log('[live] GraphQL failed:', e.message); }
try { acts = await activity(5); } catch (e) { console.log('[live] events failed:', e.message); }
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/live.svg`, render({ cal, prof, acts, now }));
writeFileSync(`${OUT}/live.json`, JSON.stringify({ updated: new Date(now).toISOString(), total: cal.total, ...streaks(cal.days), ...prof, activity: acts }, null, 1));
console.log(`[live] ${cal.total} contributions, ${cal.days.length} days, ${acts.length} activity lines, breakdown ${prof ? 'yes' : 'no'}`);
