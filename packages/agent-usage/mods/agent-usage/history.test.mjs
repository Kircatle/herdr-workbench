import { test } from "node:test";
import assert from "node:assert/strict";
import { cursorReading } from "./cursor.js";
import { weekView, importedViews } from "./reduce.js";
import { quotaId } from "./subscriptions.js";
import { widgetRows, limitBlock } from "./limits.js";
import { HOUR_MS, WEEK_MS, MONTH_MAX_DAYS, evenAt, usableMsBetween, pace } from "./pace.js";

const time = (day, hour = 0) => +new Date(2026, 11, day, hour);
const now = time(14, 16);
const snapshot = points => cursorReading({at: now / 1000, windows: [], teamSpend: {
  start: time(1, 7) / 1000, reset: time(32, 7) / 1000, usedCents: 9600, limitCents: 10000,
  history: points && {points, count: 84, tokens: 200, models: []}
}},now).budget;
const chart = (q,at=now) => weekView({rows:[],cursor:{month:q,at:q.at,source:q.source}},at,"cursor");

test("a quiet weekend stays visible without replacing the full-cycle forecast", () => {
  const q = snapshot([[time(9,2),4500],[time(11,3),9500],[time(14,13),9600.034]]);
  const w = chart(q);
  assert.deepEqual(w.pace, pace(96,w.end,now,w.end-w.start,MONTH_MAX_DAYS));
  assert.ok(w.pace.runsOutAt >= time(15,8) && w.pace.runsOutAt < time(15,10));
  assert.equal((w.pace.rate * 16 * HOUR_MS).toFixed(1),"7.1");
  assert.deepEqual(w.pace,chart(snapshot([[time(14,15),9600]])).pace);
  assert.deepEqual(w.daily.slice(-4).map(d => Math.round(d.spent)),[5000,0,0,100]);
  assert.equal(w.tops[0][w.times.lastIndexOf(time(11,3))],95);
  assert.deepEqual(chart({...q,at:time(15)},time(15)).times.slice(0,-1),w.times.slice(0,-1));
  const b = limitBlock(w.pct,w.end,w.end-w.start,now);
  assert.deepEqual(b.pace,w.pace);
  const [row] = widgetRows(null,null,now,null,null,[],{cursorBudget:q});
  assert.match(row.words,/^dry tomorrow ~09:00$/);
});

test("missing history leaves the balance and full-cycle projection intact", () => {
  for(const pts of [null,[],[[time(3),9000]],[[now+1,9600]],[[time(10),9900],[time(12),9600]]]) {
    const w=chart(snapshot(pts));
    assert.equal(w.history,undefined);
    assert.deepEqual(w.pace,pace(96,w.end,now,w.end-w.start,MONTH_MAX_DAYS));
    assert.equal(w.projection.at(-1)[0],w.pace.runsOutAt);
    assert.ok(w.times.every(t => t === now));
  }
});

test("night charges stay visible while the forecast clock pauses from midnight to 08:00", () => {
  const w = chart(snapshot([[time(8,2),3000],[time(8,7),9600]]));
  assert.equal(w.daily.find(d=>d.day===time(8)).spent,9600);
  assert.equal(usableMsBetween(time(8),time(8,8)),0);
  assert.equal(evenAt(time(8),time(9),time(8,6)),0);
  assert.equal(evenAt(time(8),time(9),time(8,16)),50);
});

test("linked Codex CLI preserves sampled days only for the same account window", () => {
  const resets=time(16,8);
  const native={at:time(13),week:{resets,pct:48,trail:[[time(10,1),40],[time(11,2),48]]}};
  const cli={provider:"codex",source:"CLI",key:"key",machine:null,at:now,week:{resets,pct:49}};
  const prefs={links:{[quotaId(cli)]:"codex"}};
  const view = () => importedViews({codex:native},[cli],prefs,now,now).codex;
  const w=view();
  assert.deepEqual(w.pace,pace(49,resets,now,WEEK_MS));
  // A second day with an unchanged reading is evidence of an idle day.
  // The missing 12th is unknown and must not be invented.
  assert.deepEqual(w.daily.map(d=>[new Date(d.day).getDate(),d.value]),[[10,40],[11,48],[13,48],[14,49]]);
  assert.equal(w.tops[0].at(-1),49);
  cli.week={resets:now+WEEK_MS-60000,pct:1};
  assert.deepEqual(view().daily.map(d=>d.value),[1]);
  assert.deepEqual(view().pace,pace(1,cli.week.resets,now,WEEK_MS));
});
