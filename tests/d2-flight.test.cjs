const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function scriptFrom(marker) {
  const start = html.indexOf(marker);
  assert.notEqual(start, -1);
  return html.slice(start, html.indexOf('</script>', start));
}

function setup() {
  let response, poll, now = 0, nextId = 0, frames = new Map();
  const metrics = new Map(), calls = [];
  const context = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => calls.push([key, ...args]);
    }
  });
  const canvas = { getContext: () => context };
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (id === 'd2FlightCanvas') return canvas;
      if (!metrics.has(id)) metrics.set(id, {});
      return metrics.get(id);
    }
  };
  const env = vm.createContext({
    window: {}, location: {hostname:'127.0.0.1', port:'8770'}, document, console,
    performance: {now: () => now},
    setInterval(fn) { poll = fn; }, setTimeout() {},
    requestAnimationFrame(fn) { frames.set(++nextId, fn); return nextId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    async fetch() { return {ok:true, json:async () => response}; }
  });
  vm.runInContext(scriptFrom('/* ===== V96 SHOT DISTANCE HISTORY FUNCTION'), env);
  vm.runInContext(scriptFrom('/* ===== D2 LOCAL LAUNCH CLIENT'), env);
  return {
    async send(data) { response = data; await poll(); },
    frame(ms) {
      now += ms;
      calls.length = 0;
      const pending = frames;
      frames = new Map();
      for (const fn of pending.values()) fn(now);
      return calls.slice();
    },
    value(id) { return metrics.get(id)?.textContent; },
    history: env.window.SVShotPanel.history
  };
}

const shot = {
  seq:1, timestamp:1001, source:'D2-DISTANCE-ONLY-CAL',
  ballSpeed:18, launch:30, direction:0, carry:30, total:35,
  side:0, apex:5, backSpin:2800, sideSpin:0, flightTime:1.5,
  trajectory:[
    {t:.05,x:1,y:0,z:0}, {t:.75,x:16,y:0,z:5}, {t:1.4,x:29,y:0,z:0},
    {t:1.7,x:32,y:0,z:0}, {t:2,x:35,y:0,z:0}
  ]
};
async function started() {
  const app = setup();
  await app.send({seq:0});
  return app;
}
function ball(calls) {
  return calls.find(call => call[0] === 'arc' && call[3] >= 3)?.slice(1,3);
}
function screen(x,y=0,z=0) {
  const p=x/300, len=Math.hypot(678,-166), side=y*Math.max(.72,2.25-1.1*p);
  return [70+678*p+166/len*side,230-166*p+678/len*side-z*Math.max(.65,1.55-.55*p)];
}
function near(actual, expected) {
  assert.ok(actual && actual.length === expected.length);
  expected.forEach((value, i) => assert.ok(Math.abs(actual[i]-value)<1e-7));
}

test('D2 baseline, duplicate polls, restart heartbeat and next shot', async () => {
  const app=setup();
  await app.send(shot);
  assert.equal(app.history.length,0);
  const next={...shot,seq:2,timestamp:1002};
  await app.send(next);
  await app.send(next);
  await app.send({seq:0});
  assert.equal(app.history.length,1);
  await app.send({...shot,seq:1,timestamp:1003});
  assert.equal(app.history.length,2);
});

test('missing distances stay out of averages, zero and estimates stay distinct',async () => {
  const app=await started();
  await app.send(shot);
  await app.send({...shot,seq:2,timestamp:1002,carry:' ',total:false,apex:null,
    side:null,backSpin:null,spinSource:'ESTIMATE',sideSpin:-200});
  assert.equal(app.history.length,1);
  for(const id of ['d2MetricCarry','d2MetricTotal','d2MetricSmash','d2MetricSide','d2MetricBack'])
    assert.equal(app.value(id),'--');
  assert.equal(app.value('d2Apex'),'-- m');
  assert.equal(app.value('d2MetricSideSpin'),'추정 L200');
  assert.equal(app.value('d2MetricDirection'),'C');
  await app.send({...shot,seq:3,timestamp:1003,carry:0,total:0});
  assert.equal(app.value('shotAverageCarry'),'15.0');
  assert.equal(app.value('shotAverageTotal'),'17.5');
  assert.equal(app.value('d2MetricCarry'),'0.0');
  assert.equal(app.value('d2MetricSideSpin'),'0');
});

test('ball leaves the tee, passes between samples, lands at carry and stops at total',async () => {
  const app=await started();
  await app.send(shot);
  near(ball(app.frame(0)),screen(0));
  near(ball(app.frame(400)),screen(8.5,0,2.5));
  const landing=app.frame(1100);
  near(ball(landing),screen(30));
  assert.ok(landing.some(c=>c[0]==='ellipse' && c[3]===3.3));
  const roll=app.frame(250);
  assert.ok(roll.some(c=>c[0]==='setLineDash' && c[1].join()==='4,3'));
  near(ball(app.frame(250)),screen(35));
  assert.equal(app.frame(30).length,0);
});

test('fixed scale separates 300 and 320 metres and preserves both lateral signs',async () => {
  const app=await started();
  for(const [i,[d,y]] of [[300,0],[320,0],[320,-12],[320,12]].entries()){
    await app.send({...shot,seq:i+1,timestamp:1001+i,carry:d,total:d,side:y,flightTime:1,
      trajectory:[{t:0,x:0,y:0,z:0},{t:1,x:d,y,z:0}]});
    near(ball(app.frame(1000)),screen(d,y));
  }
});

test('a new shot without usable coordinates clears the old animation and keeps valid metrics',async () => {
  const app=await started();
  await app.send(shot);
  app.frame(200);
  await app.send({...shot,seq:2,timestamp:1002,total:40,trajectory:[{t:0,x:0,y:0,z:0},{t:1,x:0,y:null,z:0}]});
  assert.equal(app.value('d2MetricTotal'),'40.0');
  assert.equal(ball(app.frame(100)),undefined);
  await app.send({...shot,seq:3,timestamp:1003,trajectory:[]});
  assert.equal(ball(app.frame(100)),undefined);
});
