import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, rangeView, yearView, dayString } from "./reduce.js";
import { collectionKey, quotaPrefs } from "./subscriptions.js";

const at = (d, h=0, m=0) => +new Date(2026, 11, d, h, m);
const now = at(14, 16, 23);
const max = "claude-opus-5-5-max", xhigh = "claude-opus-5-5-xhigh";
const history = {
  count: 5, tokens: 1000, revision: "v1",
  points: [[at(7,20),80],[at(8,2),365],[at(14,1),500]],
  buckets: [
    [at(7,20),xhigh,1,80,10,10,0,80],
    [at(8,2),xhigh,2,285,20,20,10,450],
    [at(14,1),max,1,100,5,5,0,290],
    [at(14,1),xhigh,1,35,8,4,2,86],
  ],
  sessions: [[at(8,2),500,285],[at(14,1),400,135]]
};
const budget = {start: at(1), resets: at(32), at: now, history, usedCents: 500};
const doc = {rows:[{agent:"codex",where:"host",project:"/work/dev/app",d:dayString(now),h:1,n:1,model:"gpt-5.1-codex",in:3,out:5,cw:2,cr:90,cost:12}]};
const data = prepare([{machine:null,doc},{machine:"remote",doc}],now,{}, {},budget);
const view = (id,filter=null) => rangeView(data,id,filter,now,[]);

test("Cursor paid tokens count once across hosts and never enter the API estimate", () => {
  const w = view("week");
  assert.deepEqual([w.T, w.cost, w.paid], [1100, 24, 4.2]);
  assert.equal(w.bars.reduce((s,b) => s+b.v,0), w.T);
  assert.equal(w.bars[0].paid, 2.85);
  assert.equal(w.bars[6].paid, 1.35);
  assert.equal(w.byAgent.codex.T, 200);
  assert.deepEqual(w.byAgent.cursor.models.map(m=>[m.name,m.calls,m.T,m.cost]),
    [["Opus 5.5 XHigh",3,600,3.2],["Opus 5.5 Max",1,300,1]]);
  assert.deepEqual(w.machines.map(m=>[m.m,m.T,m.share]),[["",100,0.5],["remote",100,0.5]]);
  assert.deepEqual(w.projects.map(p=>[p.T,p.share]),[[100,0.5],[100,0.5]]);
  assert.equal(w.projectTokens,200);
  assert.equal(w.machineTokens,200);
  assert.equal(Object.keys(data.projects).length,2);
  assert.ok(w.segKeys.every(k=>data.projects[k]?.path));
  assert.equal(w.bars.reduce((sum,b)=>sum+b.segs[w.segKeys.length],0),900);
  const selected = view("week",w.projects[0].key);
  assert.equal(selected.paid,undefined);
  assert.equal(selected.byAgent.cursor,undefined);
  assert.equal(selected.machines[0].share,1);
  assert.equal(w.biggest[0].p,null);
  assert.equal(w.biggest[0].agent,"cursor");
  assert.equal(w.biggest[0].title,null);
});

test("Unmatched Cursor activity has no projects or machines and keeps overnight dates", () => {
  const cursorOnly = prepare([],now,{}, {},budget);
  const day = rangeView(cursorOnly,"day",null,now,[]);
  assert.deepEqual(day.projects,[]);
  assert.deepEqual(day.machines,[]);
  assert.deepEqual(day.segKeys,[]);
  assert.equal(day.sub,null);
  assert.deepEqual(day.tokens, [13,9,2,376]);
  assert.deepEqual([day.T,day.n,day.cost,day.paid],[400,2,0,1.35]);
  assert.equal(day.bars.find(b=>b.at===at(14,1)).v,400);
  assert.equal(day.byAgent.codex,undefined);
  for(const id of ["month","all"]) {
    const v = rangeView(cursorOnly,id,null,now,[]);
    assert.deepEqual([v.T,v.paid,v.cursorStart],[1000,5,at(1)]);
    assert.equal(v.prev,null);
  }
  const year = yearView(data,now);
  const val = d => year.vals[Math.round((at(d)-year.first)/86400000)];
  assert.deepEqual(val(8),[500,0,0,2.85]);
  assert.deepEqual(val(14),[600,24,0,1.35]);
});

test("Incomplete, legacy and expired summaries add no fabricated token rows", () => {
  for(const b of [null,{...budget,resets:now},{...budget,usedCents:1},
      {...budget,history:{...history,count:4}},{...budget,history:{...history,tokens:90}},
      {...budget,history:{...history,buckets:null}},{...budget,history:{...history,buckets:[[]]}}]){
    assert.equal(prepare([],now,{}, {},b).rows.length,0);
  }
});

test("Rebuild the cached totals for a changed Cursor report, independent of poll time", () => {
  const stamp = Date.now();
  const panel = {at:stamp/1000,windows:[],teamSpend:{start:stamp/1000-60,reset:stamp/1000+3600,
    usedCents:500,limitCents:700,history:{...history,points:[[stamp,500]]}}};
  const key = () => collectionKey(["cursor"],quotaPrefs(k=>k==="agents-limits.cursor" ? panel : undefined));
  const before = key();
  panel.at+=1;
  assert.equal(key(),before);
  panel.teamSpend.history.revision="v2";
  assert.notEqual(key(),before);
});

const a = "a".repeat(32), b = "b".repeat(32);
const linked = { ...budget, history: { ...history,
  buckets: history.buckets.map((row,i)=>[...row,[-1,0,1,1][i]]),
  sessions: history.sessions.map((s,i)=>[...s,[a,b][i]])
}};
test("Cursor joins existing projects on the matching host and works with project filtering", () => {
  const local = { ...doc, cursorSessions:[[a,"/work/dev/app",false]] };
  const remote = { ...doc, cursorSessions:[[b,"/work/dev/app",true]] };
  const data = prepare([{machine:null,doc:local},{machine:"box",doc:remote}], now,{}, {},linked);
  const w = rangeView(data,"week",null,now,[]);
  assert.equal(w.T,1100);
  assert.equal(w.projects.length,2);
  assert.equal(w.projectTokens,w.T);
  assert.equal(w.machineTokens,w.T);
  assert.equal(w.sub,400/1100);
  assert.deepEqual(w.machines.map(m=>[m.m,m.T,m.paid,m.cost]),[["",600,2.85,12],["box",500,1.35,12]]);
  assert.deepEqual(w.projects.map(p=>[p.T,p.paid,p.cost,p.sessions]),[[600,2.85,12,1],[500,1.35,12,1]]);
  for (const p of w.projects) {
    const filtered = rangeView(data,"week",p.key,now,[]);
    assert.equal(filtered.byAgent.cursor.T, p.T-100);
    assert.equal(filtered.byAgent.cursor.cost,p.paid);
    assert.equal(filtered.byAgent.codex.T,100);
    assert.equal(filtered.biggest[0].p,p.key);
    assert.equal(filtered.machines.length,1);
    assert.equal(filtered.machines[0].m,data.projects[p.key].machine??"");
    assert.equal(w.bars.reduce((s,row)=>s+row.segs[w.segKeys.indexOf(p.key)],0),p.T);
    assert.equal(w.sparks[p.key].reduce((x,y)=>x+y,0),p.T);
  }
});

test("Unmatched, duplicated and host-only sessions do not invent projects or inflate totals", () => {
  const data = prepare([{machine:null,doc:{rows:[],cursorSessions:[[a,"/source/tmp/app",false],[b,null,false]]}},
    {machine:"box",doc:{rows:[],cursorSessions:[[a,"/remote/tmp/app",false]]}}],now,{}, {},linked);
  const w = rangeView(data,"all",null,now,[]);
  assert.equal(w.T,1000);
  assert.equal(w.paid,5);
  assert.equal(w.machineTokens,400);
  assert.deepEqual(w.projects,[]);
  assert.deepEqual(w.machines.map(m=>m.m),[""]);
  assert.equal(w.byAgent.cursor.T,1000);
});

test("The collector only indexes requested Cursor metadata and verifies the workspace for subagents", async t => {
  const { mkdtempSync, rmSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createHash } = await import("node:crypto");
  const { fileURLToPath } = await import("node:url");
  const { execFileSync } = await import("node:child_process");
  const base = mkdtempSync(join(tmpdir(),"cursor-sessions-"));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const cwd = join(base,"source","repo");
  const workspace = createHash("md5").update(cwd).digest("hex");
  const id = n => "ca386934-0e7c-4f78-acb6-12345678900"+n;
  const tag = n => createHash("sha256").update("cursor-usage/"+budget.start+"/"+id(n)).digest("hex").slice(0,32);
  const add = (n, metadata, key=workspace) => {
    const dir = join(base,".cursor","chats",key,id(n));
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,"meta.json"),JSON.stringify({title:"private title",...metadata}));
  };
  add(1,{cwd,hasConversation:true});
  add(2,{isSubagent:true});
  add(3,{cwd,updatedAtMs:budget.start-1});
  add(4,{cwd,hasConversation:false});
  add(5,{isSubagent:true},"0".repeat(32));
  add(6,{cwd},"0".repeat(32));
  const run = (...args)=>JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL("./collect.mjs",import.meta.url)),
    "--home",base,"--no-state","--no-quotas","--no-devcontainers","--no-codex","--no-claude","--no-copilot","--no-opencode","--no-agy",...args]));
  assert.equal(run().cursorSessions,undefined);
  const matched=run("--cursor-cycle",String(budget.start)).cursorSessions;
  assert.deepEqual(matched.sort(),[[tag(1),cwd,false],[tag(2),cwd,true],[tag(5),null,true],[tag(6),cwd,false]].sort());
  assert.ok(!JSON.stringify(matched).includes("private title"));
  assert.ok(!JSON.stringify(matched).includes(id(1)));
});
