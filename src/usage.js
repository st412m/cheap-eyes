// Usage log <state_dir>/usage.jsonl: one record per job. Never task text, file
// content or model output — names, sizes, counts, tokens, cost, time.
import fs from 'node:fs/promises';
import path from 'node:path';

export function usagePath(stateDir) {
  return path.join(stateDir, 'usage.jsonl');
}

export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function appendUsage(stateDir, record) {
  await fs.mkdir(stateDir, { recursive: true });
  await fs.appendFile(usagePath(stateDir), JSON.stringify(record) + '\n');
}

export async function readUsage(stateDir) {
  let text;
  try {
    text = await fs.readFile(usagePath(stateDir), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a torn last line after a crash: skip it
    }
  }
  return out;
}

export function spentOnDay(records, day) {
  let s = 0;
  for (const r of records) if (!r.dry_run && typeof r.cost === 'number' && String(r.ts).startsWith(day)) s += r.cost;
  return s;
}

function bump(map, key, r) {
  if (!Object.hasOwn(map, key)) Object.defineProperty(map, key, { value: { jobs: 0, cost: 0, tokens_in: 0, tokens_out: 0, failed: 0 }, enumerable: true });
  const a = map[key];
  a.jobs++;
  a.cost += r.cost ?? 0;
  a.tokens_in += r.tokens_in ?? 0;
  a.tokens_out += r.tokens_out ?? 0;
  if (r.status && r.status !== 'done') a.failed++;
}

export function addBilling(map, { model, provider, type, calls = 1, tokens_in = 0, tokens_out = 0, cost }) {
  const key = JSON.stringify([model, provider, type]);
  const row = map.get(key) ?? { model, provider, type, calls: calls === null ? null : 0, tokens_in: 0, tokens_out: 0, cost: 0 };
  if (calls !== null) row.calls += calls;
  row.tokens_in += tokens_in;
  row.tokens_out += tokens_out;
  row.cost += cost;
  map.set(key, row);
}

const BILLING_TYPES = new Set(['measured', 'estimated', 'failed attempt estimate']);
const amount = (n) => Number.isFinite(n) && n >= 0;
const count = (n) => Number.isSafeInteger(n) && n >= 0;

function jobBilling(r) {
  const { billing } = r;
  const tokens_in = r.tokens_in ?? 0;
  const tokens_out = r.tokens_out ?? 0;
  const cost = r.cost ?? 0;
  if (Array.isArray(billing) && billing.every((v) => v && typeof v.model === 'string' && v.model.length &&
    (v.provider === null || typeof v.provider === 'string') && BILLING_TYPES.has(v.type) &&
    count(v.calls) && v.calls > 0 && count(v.tokens_in) && count(v.tokens_out) && amount(v.cost))) {
    const sums = { tokens_in: 0, tokens_out: 0, cost: 0, calls: 0 };
    for (const row of billing) {
      sums.tokens_in += row.tokens_in;
      sums.tokens_out += row.tokens_out;
      sums.cost += row.cost;
      sums.calls += row.calls;
    }
    if (sums.tokens_in === tokens_in && sums.tokens_out === tokens_out &&
      Math.abs(sums.cost - cost) <= Number.EPSILON * Math.max(cost, sums.cost) * Math.max(4, sums.calls)) return billing;
  }
  const ids = [...new Set(Array.isArray(r.models_used) ? r.models_used : [])];
  if (!ids.length && !cost && !tokens_in && !tokens_out) return [];
  return [{ model: ids.length === 1 ? ids[0] : null, provider: null, type: r.cost_estimated ? 'legacy estimate' : 'legacy', calls: null, tokens_in, tokens_out, cost }];
}

export function usageBilling(records) {
  const rows = new Map();
  for (const r of records) {
    if (!r.dry_run && r.tool === 'eyes_run') for (const row of jobBilling(r)) addBilling(rows, row);
  }
  return [...rows.values()];
}

// Totals for today (UTC) and all time, by alias and by model id actually used. Probes
// of the model pick are counted apart (count and cost): they are spent within the
// daily budget but are not jobs.
export function aggregate(records, today) {
  const empty = () => ({ jobs: 0, cost: 0, estimated: 0, tokens_in: 0, tokens_out: 0, by_alias: {}, by_model: {}, probes: { count: 0, cost: 0 } });
  const res = { today: empty(), all: empty() };
  for (const r of records) {
    if (r.dry_run) continue;
    if (r.tool === 'probe') {
      for (const s of String(r.ts).startsWith(today) ? [res.all, res.today] : [res.all]) {
        s.probes.count++;
        s.probes.cost += r.cost ?? 0;
      }
      continue;
    }
    if (r.tool !== 'eyes_run') continue;
    const perModel = new Map();
    for (const row of jobBilling(r)) {
      const { model, cost, tokens_in, tokens_out } = row;
      if (model === null) continue;
      const a = perModel.get(model) ?? { status: r.status, cost: 0, tokens_in: 0, tokens_out: 0 };
      a.cost += cost;
      a.tokens_in += tokens_in;
      a.tokens_out += tokens_out;
      perModel.set(model, a);
    }
    const scopes = [res.all];
    if (String(r.ts).startsWith(today)) scopes.push(res.today);
    for (const s of scopes) {
      s.jobs++;
      s.cost += r.cost ?? 0;
      if (r.cost_estimated) s.estimated++;
      s.tokens_in += r.tokens_in ?? 0;
      s.tokens_out += r.tokens_out ?? 0;
      bump(s.by_alias, r.mode === 'grep' ? '(grep, no model)' : (r.alias ?? '(raw id)'), r);
      for (const [id, usage] of perModel) bump(s.by_model, id, usage);
    }
  }
  return res;
}
