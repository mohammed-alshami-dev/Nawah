// Public idea assessment (landing page). Only a visitor whose idea went through it may create an account (see signup.js).
// The assessment spends the shared free AI quota for anonymous visitors, so it is limited per address and per day.
const express = require('express');
const crypto = require('crypto');
const { db } = require('../db');
const A = require('../accounts');
const P = require('../planner');
const { cookies } = require('../auth');
const { aiReady } = require('../ai');
const { SECURE } = require('../config');
const LEAD_DAYS = 7; // how long an assessment allows signing up

const router = express.Router();
const limit = (name, fallback) => Number(process.env[name]) || fallback;
const DAY = 864e5;
const PREVIEW_TASKS = 3; // the rest of the plan stays locked until the visitor creates an account
let inFlight = 0;

const ipHash = (req) => A.sha256('lead:' + req.ip);
const fail = (res, status, error) => res.status(status).json({ error });

// what a visitor may see: enough to be convinced, not enough to use without an account
function teaser(plan) {
  const shown = plan.tasks.slice(0, PREVIEW_TASKS);
  return {
    feasibility: plan.feasibility, weeks: plan.weeks, summary: plan.summary.slice(0, 220), phases: plan.phases,
    requirements: plan.requirements.length, risks: plan.risks.length, tasks: shown.map((t) => ({ title: t.title, phase: t.phase, days: t.days })),
    locked: Math.max(0, plan.tasks.length - shown.length), links: plan.tasks.reduce((n, t) => n + t.deps.length, 0), total: plan.tasks.length,
  };
}

router.post('/api/assess', A.sameSite, async (req, res) => {
  if (!aiReady()) return fail(res, 503, 'closed');
  if (req.body.website) return fail(res, 400, 'input'); // hidden field: only automated forms fill it
  const now = Date.now(), ip = ipHash(req);
  const lang = req.lang;
  const title = A.cleanLabel(req.body.title, 80), description = String(req.body.description || '').trim().slice(0, 2000);
  const weeks = Math.round(Number(req.body.weeks)), size = Math.round(Number(req.body.size));
  const picked = [...new Set([].concat(req.body.specialties || []).filter((k) => Object.hasOwn(A.SPECIALTIES, k)))].slice(0, 6);
  if (!title || description.length < 30 || !(weeks >= 2 && weeks <= 60) || !(size >= 1 && size <= 6)) return fail(res, 400, 'input');
  if (req.body.consent !== '1') return fail(res, 400, 'input');

  if (Number((await db.prepare('SELECT COUNT(*) n FROM leads WHERE ip_hash=? AND created_at>?').get(ip, now - DAY)).n) >= limit('LEAD_ASSESS_PER_IP_DAY', 5)) return fail(res, 429, 'quota');
  const used = async (sql, ...p) => Number((await db.prepare(sql).get(...p)).n);
  if (await used('SELECT COUNT(*) n FROM ai_usage WHERE project_id=0 AND created_at>?', now - DAY) >= limit('AI_DAILY_LANDING', 40)
    || await used('SELECT COUNT(*) n FROM ai_usage WHERE created_at>?', now - DAY) >= limit('AI_DAILY_TOTAL', 300)) return fail(res, 429, 'quota');
  if (inFlight >= 3) return fail(res, 503, 'busy');

  // people are only specialities here: they have no accounts yet (negative ids can never match a real user)
  const members = Array.from({ length: size }, (_, i) => ({ id: -(i + 1), label: 'M' + (i + 1), specialty: picked[i] || '' }));
  const input = { title, description, weeks, tech: P.line(req.body.tech, 300), size, specialties: picked, lang };
  await db.prepare('INSERT INTO ai_usage(project_id,user_id,created_at) VALUES(0,0,?)').run(now);
  inFlight++;
  let plan;
  try { plan = await P.makePlan(input, members, lang); } finally { inFlight--; }
  if (!plan) return fail(res, 503, 'busy');
  const token = crypto.randomBytes(24).toString('hex');
  await db.prepare('INSERT INTO leads(token_hash,ip_hash,input,plan,status,created_at) VALUES(?,?,?,?,?,?)')
    .run(A.sha256(token), ip, JSON.stringify(input), JSON.stringify(plan), 'assessed', now);
  res.setHeader('Set-Cookie', `lead=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${LEAD_DAYS * 86400}${SECURE ? '; Secure' : ''}`);
  res.json({ preview: teaser(plan) });
});

// the assessment behind this browser's sign-up pass, if it is still unused and recent
async function leadFor(req) {
  const value = String(cookies(req).lead || '');
  const token = /^[a-f0-9]{48}$/.test(value) ? value : '';
  if (!token) return null;
  return db.prepare("SELECT * FROM leads WHERE token_hash=? AND status='assessed' AND created_at>?").get(A.sha256(token), Date.now() - LEAD_DAYS * DAY);
}

module.exports = { router, leadFor };
