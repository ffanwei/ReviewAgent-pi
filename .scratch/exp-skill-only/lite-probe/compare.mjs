import fs from 'node:fs';
import path from 'node:path';

const [liteAuditPath, fullAuditPath] = process.argv.slice(2);
const lite = JSON.parse(fs.readFileSync(liteAuditPath, 'utf8'));
const full = JSON.parse(fs.readFileSync(fullAuditPath, 'utf8'));
const key = f => `${f.file}:${f.line}:${f.title}`;
const near = (a,b) => a.file===b.file && Math.abs(a.line-b.line)<=2;
const overlap = (xs, ys) => xs.filter(x => ys.some(y => near(x,y))).length;
console.log('lite findings', lite.findings.length, 'full findings', full.findings.length);
console.log('line-overlap(lite∩full)', overlap(lite.findings, full.findings), 'of', Math.min(lite.findings.length, full.findings.length));
for (const [name, a] of [['lite',lite],['full',full]]) {
  console.log(`\n${name}: requests=${a.requests.length} toolCalls=${a.toolCallLog.length} rounds=${a.rounds} durationMs=${a.durationMs} truncated=${a.truncated}`);
  console.log('phaseLog', (a.phaseLog??[]).map(p=>`${p.phase}(req=${p.requestCount})`).join(' | '));
  console.log('lite record', JSON.stringify(a.lite));
  console.log('evidenceGrounding', JSON.stringify(a.evidenceGrounding));
  console.log('coverage', JSON.stringify(a.coverage?.counts));
  console.log('rejections', JSON.stringify(a.rejections?.reduce((m,r)=>(m[r.stage]=(m[r.stage]??0)+1,m),{})));
}
const onlyLite = lite.findings.filter(x=>!full.findings.some(y=>near(x,y)));
const onlyFull = full.findings.filter(x=>!lite.findings.some(y=>near(x,y)));
console.log('\n== only lite ==');
for (const f of onlyLite) console.log(`${f.severity} ${f.file}:${f.line} ${f.title}`);
console.log('\n== only full ==');
for (const f of onlyFull) console.log(`${f.severity} ${f.file}:${f.line} ${f.title}`);
