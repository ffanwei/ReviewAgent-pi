import fs from 'node:fs';
import path from 'node:path';

const runRoot = process.argv[2];
if (!runRoot) { console.error('usage: node analyze.mjs <runRoot>'); process.exit(2); }
const taskDir = path.join(runRoot, 'tasks', 'lite-large-mr');
const auditRoot = path.join(taskDir, 'audit');

function walk(dir, out=[]) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith('.json')) out.push(p);
  }
  return out;
}
const auditFiles = fs.existsSync(auditRoot) ? walk(auditRoot) : [];
console.log('runRoot:', runRoot);
console.log('audit files:', auditFiles.length);
for (const f of auditFiles) {
  const rel = path.relative(taskDir, f);
  let a; try { a = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { console.log(rel, 'PARSE FAIL', e.message); continue; }
  const phaseLog = a.phaseLog ?? [];
  const reqs = a.requests ?? [];
  const tools = a.toolCallLog ?? [];
  console.log('\n===', rel);
  console.log('keys:', Object.keys(a).join(','));
  console.log('rounds:', a.rounds, 'truncated:', a.truncated, 'findings:', (a.findings ?? []).length);
  console.log('lite:', JSON.stringify(a.lite));
  console.log('phaseLog:', phaseLog.map(p => `${p.round}:${p.phase}(req=${p.requestCount}${p.note ? '; ' + p.note : ''})`).join(' | '));
  console.log('requests:', reqs.length);
  if (a.explorationPlan) {
    const ep = a.explorationPlan;
    console.log('explorationPlan:', JSON.stringify({ source: ep.source, planned: ep.planned, executed: ep.executed, unplanned: ep.unplanned, mustReserve: ep.mustReserve, mustSkipped: ep.mustSkipped, denied: ep.denied }));
    console.log('plan items:', (ep.items ?? []).map(i => `${i.status}:${i.direction}:${i.file ?? ''}${i.symbol ? ':' + i.symbol : ''}${i.startLine ? ' L' + i.startLine + '-' + i.endLine : ''}${i.skipReason ? ' (' + i.skipReason + ')' : ''}`).join(' | '));
  }
  if (a.explorationCoverage) {
    const ec = a.explorationCoverage;
    console.log('explorationCoverage:', JSON.stringify({ source: ec.source, missingFiles: ec.missingFiles, retried: ec.retried, items: (ec.items ?? []).map(i => `${i.file}:${i.status}${i.reason ? '(' + i.reason + ')' : ''}`) }));
  }
  console.log('tool calls:', tools.length);
  const toolCounts = {};
  for (const t of tools) toolCounts[t.name] = (toolCounts[t.name] ?? 0) + 1;
  console.log('tool counts:', JSON.stringify(toolCounts));
  for (const t of tools) {
    const s = String(t.resultSummary ?? '').replace(/\s+/g, ' ').slice(0, 160);
    console.log('  tool', t.name, JSON.stringify(t.argumentsJson).slice(0, 180), '=>', s);
  }
  const rej = {};
  for (const r of a.rejections ?? []) rej[r.stage] = (rej[r.stage] ?? 0) + 1;
  console.log('rejections:', JSON.stringify(rej));
  if (a.rejectionCounts) console.log('rejectionCounts:', JSON.stringify(a.rejectionCounts));
  console.log('candidateNormalizations:', (a.candidateNormalizations ?? []).length);
  console.log('evidenceGrounding:', JSON.stringify(a.evidenceGrounding));
  console.log('coverage counts:', JSON.stringify(a.coverage?.counts));
  console.log('skillPassLog:', JSON.stringify(a.skillPassLog));
  console.log('findings list:');
  for (const f of a.findings ?? []) console.log(`  ${f.id} ${f.severity} ${f.file}:${f.line} ${f.title}`);
}
