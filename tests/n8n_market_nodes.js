// Runs the Markets and Fit Code nodes of n8n/workflow.json against fixtures: node tests/n8n_market_nodes.js
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'n8n');
const wf = JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf8'));
const src = (w, name) => w.nodes.find((n) => n.name === name).parameters.jsCode;
const AF = Object.getPrototypeOf(async function () {}).constructor;
async function run(w, name, { nodes = {}, input = {}, inputs = null, binary = null, exec = '77', items = {} }) {
  const each = (w.nodes.find((n) => n.name === name).parameters.mode) === 'runOnceForEachItem';
  const noItem = () => { throw new Error('.item is only available in runOnceForEachItem mode (' + name + ')'); };
  const fn = new AF('$', '$input', '$execution', 'Buffer', 'require', src(w, name));
  const ctx = { helpers: { getBinaryDataBuffer: async () => Buffer.from(binary.text), prepareBinaryData: async (b, n) => ({ size: b.length, name: n, text: b.toString() }) } };
  const $ = (n) => { if (!(n in nodes)) throw new Error("Node '" + n + "' hasn't been executed"); return { first: () => ({ json: nodes[n] }), all: () => [{ json: nodes[n] }], get item() { if (!each) noItem(); return { json: items[n] || nodes[n] }; } }; };
  const $input = { first: () => ({ json: input, binary: binary ? { data: {} } : undefined }), all: () => (inputs || [input]).map((j) => ({ json: j })), get item() { if (!each) noItem(); return { json: input }; } };
  return fn.call(ctx, $, $input, { id: exec }, Buffer, require);
}
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const throws = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
(async () => {
  const S = { run_id: 'r1', markets: ['en-AU', 'de-DE', 'ja-JP'], llm_usd: 0,
    rulebook: { category: 'weight health', tone: 'calm', claims: ['Talk to a clinician from home'], banned_media: ['syringes'] },
    hooks: [{ id: 'H1', lines: { 6: 'a', 15: 'Support for your weight, from home.', 30: 'c' } },
            { id: 'H2', lines: { 6: 'a', 15: 'Talk to a clinician from home.', 30: 'c' } }] };
  // Markets: prompt
  let r = (await run(wf, 'Markets: prompt', { nodes: { 'Compliance: apply 2': S } }))[0].json;
  const props = r.body.response_format.json_schema.schema.properties.markets.properties;
  ok(Object.keys(props).join() === 'DE,JA', 'schema asks for DE and JA only');
  ok(r.body.messages[1].content.includes('Support for your weight, from home.'), 'the 15 s lines are in the prompt');
  ok(r.skip === false, 'not skipped with markets');
  ok(/never a doctor or physician \(Arzt, 医師, médico\)/.test(r.body.messages[1].content), 'the prompt keeps clinician, never doctor (dry run 108: 医師, médico)');
  r = (await run(wf, 'Markets: prompt', { nodes: { 'Compliance: apply 2': { ...S, markets: ['en-AU'] } } }))[0].json;
  ok(r.skip === true, 'English only: the stage is skipped');
  // Markets: validate
  const llm = { choices: [{ message: { content: JSON.stringify({ markets: {
    DE: { H1: { line: 'Unterstützung für dein Gewicht, von zu Hause.', back: 'Support for your weight, from home.' },
          H2: { line: 'Sprich (bitte) mit uns.', back: 'Talk to us.' } },
    JA: { H1: { line: '体重のサポートを、自宅から。', back: 'Weight support, from home.' },
          H2: { line: '自宅から専門家に相談。', back: 'Talk to an expert from home.' } } } }) } }], usage: { cost: 0.001 } };
  const P = (await run(wf, 'Markets: prompt', { nodes: { 'Compliance: apply 2': S } }))[0].json;
  r = (await run(wf, 'Markets: validate', { nodes: { 'Markets: prompt': P }, input: llm }))[0].json;
  ok(r.lint_body.texts.length === 8 && r.lint_body.langs.join() === 'DE,DE,JA,JA,EN,EN,EN,EN', 'lint body: each line in its language, then each back-translation in English');
  ok(r.lint_body.texts[5] === 'Talk to us.' && r.lint_body.voice.join() === 'true,true,true,true,false,false,false,false', 'back-translations follow the lines, not spoken');
  ok(r.market_notes.some((n) => n.includes('DE H2') && n.includes('brackets')), 'a line with brackets is noted');
  // Markets: judge prompt
  const J = (await run(wf, 'Markets: judge prompt', { nodes: { 'Markets: validate': r }, input: { hits: [[], ['bitte'], [], []] } }))[0].json;
  ok(J.body.messages[1].content.includes('DE:H2') && J.body.messages[1].content.includes('Talk to us.') && J.body.messages[1].content.includes('bitte'), 'judge prompt has id, back-translation and hits');
  ok(Object.keys(J.body.response_format.json_schema.schema.properties).join() === 'DE:H1,DE:H2,JA:H1,JA:H2', 'judge schema keyed by market id');
  // a banned word in a back-translation (English list) counts against its line (review 12-03: the backs were never linted)
  const JB = (await run(wf, 'Markets: judge prompt', { nodes: { 'Markets: validate': r }, input: { hits: [[], [], [], [], [], ['medication'], [], []] } }))[0].json;
  ok(/DE:H2 \[DE voice-over line\] HARD WORD LIST HIT: medication \(in the back-translation\)/.test(JB.body.messages[1].content), 'judge is told about a back-translation hit');
  const fb = (await run(wf, 'Markets: apply', { nodes: { 'Markets: validate': r, 'Markets: lint (POST /lint)': { hits: [[], [], [], [], [], [], ['prescription'], []] } },
    input: { judge: { 'DE:H1': { ok: true, rewrite: '' }, 'DE:H2': { ok: true, rewrite: '' }, 'JA:H1': { ok: true, rewrite: '' }, 'JA:H2': { ok: true, rewrite: '' } } } }))[0].json;
  ok(!fb.market_lines.JA.H1 && fb.market_notes.some((n) => n.startsWith('JA H1 dropped') && n.includes('prescription')), 'a back-translation hit with no rewrite drops the line');
  // Markets: apply (after judge): a failing line takes its rewrite, a rewrite that still hits is dropped
  const V = { judge: { 'DE:H1': { ok: true, rewrite: '' }, 'DE:H2': { ok: false, rewrite: 'Sprich mit uns.' },
    'JA:H1': { ok: true, rewrite: '' }, 'JA:H2': { ok: false, rewrite: '痩せる注射の相談。' } } };
  const lint1 = { 'Markets: lint (POST /lint)': { hits: [[], [], [], []] } };
  const vr = r;
  // fail closed: the judge says ok but the line has a lint hit, no rewrite -> dropped
  let f = (await run(wf, 'Markets: apply', { nodes: { 'Markets: validate': vr, 'Markets: lint (POST /lint)': { hits: [[], [], ['痩せる'], []] } },
    input: { judge: { 'DE:H1': { ok: true, rewrite: '' }, 'DE:H2': { ok: true, rewrite: '' }, 'JA:H1': { ok: true, rewrite: '' }, 'JA:H2': { ok: true, rewrite: '' } } } }))[0].json;
  ok(!f.market_lines.JA.H1 && f.market_notes.some((n) => n.startsWith('JA H1 dropped')) && f.market_lines.DE.H1 && f.market_lines.JA.H2, 'judge ok but lint hit: line dropped, others kept');
  // ... and with a rewrite it is rewritten and re-linted
  f = (await run(wf, 'Markets: apply', { nodes: { 'Markets: validate': vr, 'Markets: lint (POST /lint)': { hits: [[], [], ['痩せる'], []] } },
    input: { judge: { 'DE:H1': { ok: true }, 'DE:H2': { ok: true }, 'JA:H1': { ok: true, rewrite: '自宅から相談。' }, 'JA:H2': { ok: true } } } }))[0].json;
  ok(f.rewritten.join() === 'JA:H1' && f.lint_body.texts.join() === '自宅から相談。', 'judge ok but lint hit, with a rewrite: rewritten and sent to lint 2');
  ok(/JSON object/.test(await throws(run(wf, 'Markets: apply', { nodes: { 'Markets: validate': vr, ...lint1 }, input: { choices: [{ message: { content: 'null' } }] } }))), 'a judge answer of null gets the friendly error');
  r = (await run(wf, 'Markets: apply', { nodes: { 'Markets: validate': vr, ...lint1 }, input: V }))[0].json;
  ok(r.market_lines.DE.H2.line === 'Sprich mit uns.', 'rewrite used');
  ok(r.lint_body.texts.length === 2 && r.lint_body.langs.join() === 'DE,JA', 'only the rewrites go to lint 2');
  const L2 = { hits: [[], ['痩せる注射']] };     // lint 2 on the two rewrites
  r = (await run(wf, 'Markets: apply 2', { nodes: { 'Markets: apply': r }, input: L2 }))[0].json;
  ok(!r.market_lines.JA.H2 && r.market_notes.some((n) => n.startsWith('JA H2 dropped')), 'still-banned rewrite dropped');
  ok(r.market_lines.DE.H2.line === 'Sprich mit uns.' && r.market_lines.DE.H1.back, 'passing lines kept with back-translation');
  ok(!('lint_body' in r) && !('rewritten' in r), 'scratch fields removed');
  const jp = (await run(wf, 'Compliance: judge prompt', { nodes: { 'Compliance: collect': { rulebook: S.rulebook, comp_items: [{ id: 'H1:15', kind: 'line', text: 'x' }] } }, input: { hits: [[]] } }))[0].json;
  ok(jp.body.messages[0].content.includes('fictional weight health service') && !/sleep/i.test(jp.body.messages[0].content + jp.body.messages[1].content), 'English judge prompt uses the rulebook category, no sleep wording');
  // Brief form and run state
  const form = wf.nodes.find((n) => n.name === 'Brief form').parameters;
  const fields = form.formFields.values.map((f) => f.fieldLabel);
  ok(fields.indexOf('Markets') === fields.indexOf('B-roll') + 1, 'Markets field follows B-roll');
  const mf = form.formFields.values.find((f) => f.fieldLabel === 'Markets');
  ok(mf.fieldType === 'checkbox' && mf.fieldOptions.values.map((o) => o.option).join() === 'en-AU,de-DE,ja-JP,es-ES' && !mf.requiredField, 'Markets is an optional checkbox with four options');
  ok(form.formDescription === 'One clip and a short brief in, up to 30 checked ad versions out for you to review.', 'form description');
  const base = { Brand: 'Merra', Product: 'p', Offer: 'o', 'Key message 1': 'a', 'Key message 2': 'b', 'Key message 3': 'c', 'Shot list': 'S1 auto', 'Source clip link': 'https://example.com/a.mp4' };
  const mk = async (m) => (await run(wf, 'Run: ids and brief', { input: { ...base, ...(m ? { Markets: m } : {}) } }))[0].json.markets.join();
  ok(await mk(['de-DE', 'es-ES']) === 'en-AU,de-DE,es-ES', 'en-AU always first');
  ok(await mk(['ja-JP', 'en-AU']) === 'en-AU,ja-JP', 'en-AU not duplicated');
  ok(await mk(null) === 'en-AU', 'no field: English only');
  const sp = (await run(wf, 'Scripts: prompt', { nodes: { 'Reframe: keep': { brief: { key_messages: ['a', 'b', 'c'] }, beats: [{ name: 'S1', role: 'x' }], rulebook: { ...S.rulebook, shots: ['s'] } } } }))[0].json;
  ok(sp.body.messages[0].content.includes('fictional weight health brand'), 'script prompt takes the category from the rulebook');

  // Fit: list — one /fit per distinct (lang, hook, length) line, English included, using a 9X16 version id
  const M = { EN: { lengths: [6, 15, 30], formats: ['9X16', '1X1', '16X9'] }, DE: { lengths: [15], formats: ['9X16', '1X1'] } };
  const F = { ...S, markets: ['en-AU', 'de-DE'], voice_mode: 'stub', market_lines: { DE: { H1: { line: 'Hallo.', back: 'Hello.' } } } };
  let items = await run(wf, 'Fit: list', { nodes: { 'Markets: done': F, 'Markets: get matrix': M } });
  const vs = items.map((i) => i.json.body.version);
  ok(vs.includes('H1_6S_9X16') && vs.includes('H1_15S_9X16_DE') && !vs.includes('H2_15S_9X16_DE') && vs.length === 7, 'fit list: 6 English lines + 1 German: ' + vs.join(','));
  // Render: plan — market versions with their own line and disclaimer
  const R = { ...F, beats: [], disclaimer: 'EN disc', source: 'runs/r1/source.mp4', slots: {},
    rulebook: { ...S.rulebook, brand: 'Testbrand', markets: { DE: { disclaimer: 'DE disc' } } },
    fit: { 'H1_15S_9X16_DE': { verdict: 'fits' } } };
  items = await run(wf, 'Render: plan', { nodes: { 'Markets: get matrix': M }, input: R });
  const de = items.map((i) => i.json).filter((j) => j.version.endsWith('_DE'));
  ok(de.length === 2 && de[0].body.vo_text === 'Hallo.' && de[0].body.disclaimer === 'DE disc', 'DE versions: own line and disclaimer');
  ok(items.length === 20, '18 English + 2 German: ' + items.length);
  ok(de[0].back === 'Hello.' && de[0].lang === 'DE' && items[0].json.body.music === 'brand/music.m4a', 'plan item carries back-translation, lang; default brand folder');
  items = await run(wf, 'Render: plan', { nodes: { 'Markets: get matrix': M }, input: { ...R, markets: ['en-AU'], brand_dir: 'brands/weight' } });
  ok(items.length === 18 && items[0].json.body.music === 'brands/weight/music.m4a' && items[0].json.body.logo === 'brands/weight/logo.png', 'English only: 18, brand folder from the run');
  // Fit: collect — verdicts keyed by every format's version id; long and error go to the shorten pass; a read-back miss is dropped at once
  const fitItem = (lang, hook, l, fit) => ({ lang, hook, length_s: l, line: 'line ' + lang + hook + l, body: { version: hook + '_' + l + 'S_9X16' + (lang === 'EN' ? '' : '_' + lang) }, fit });
  const FS = { ...F, hooks: [{ id: 'H1', lines: { 6: 'a', 15: 'b', 30: 'c' } }, { id: 'H2', lines: { 6: 'a2', 15: 'b2', 30: 'c2' } }],
    market_lines: { DE: { H1: { line: 'Hallo.', back: 'Hello.' }, H2: { line: 'Tschüss.', back: 'Bye.' } } } };
  const coll = (await run(wf, 'Fit: collect', { nodes: { 'Markets: done': FS, 'Markets: get matrix': M }, inputs: [
    fitItem('EN', 'H1', 6, { verdict: 'long', ratio: 1.4 }),
    fitItem('EN', 'H1', 15, { verdict: 'fits', ratio: 0.9, readback: 'ok' }),
    fitItem('EN', 'H2', 6, { verdict: 'error', error: 'HTTP 500' }),
    fitItem('EN', 'H2', 15, { verdict: 'tempo', ratio: 1.05 }),
    fitItem('DE', 'H1', 15, { verdict: 'fits', ratio: 0.8, readback: 'miss' }),
    fitItem('DE', 'H2', 15, { verdict: 'fits', ratio: 0.8, readback: 'retake' })] }))[0].json;
  ok(coll.fit.H1_15S_1X1.verdict === 'fits' && coll.fit.H1_15S_16X9.ratio === 0.9 && coll.fit.H1_6S_1X1.verdict === 'long', 'fit copied to the other formats of the line');
  ok(coll.fit_long.map((x) => x.lang + x.hook + x.length_s).join() === 'ENH16,ENH26', 'long and error verdicts go to the shorten pass: ' + JSON.stringify(coll.fit_long.map((x) => x.hook + x.length_s)));
  ok(coll.dropped_lines.length === 1 && coll.dropped_lines[0].lang === 'DE' && coll.dropped_lines[0].hook === 'H1' && coll.dropped_lines[0].reason === 'voice-over read-back failed after one retake', 'read-back miss: dropped with its reason');
  ok(!coll.market_lines.DE.H1 && coll.market_lines.DE.H2 && coll.fit.H2_15S_9X16_DE.readback === 'retake', 'a miss leaves no line to render; a retake that read back is kept');
  const coll2 = (await run(wf, 'Fit: collect', { nodes: { 'Markets: done': FS, 'Markets: get matrix': M }, inputs: [fitItem('EN', 'H1', 6, { verdict: 'tempo', ratio: 1.05 }), fitItem('EN', 'H1', 15, { verdict: 'fits' })] }))[0].json;
  ok(!('fit_long' in coll2) && coll2.dropped_lines.length === 0, 'nothing long: no scratch list');
  const anyLong = new Function('$json', 'return (' + wf.nodes.find((n) => n.name === 'Fit: any long?').parameters.conditions.conditions[0].leftValue.replace(/^=\{\{/, '').replace(/\}\}$/, '') + ');');
  ok(anyLong(coll) === true && anyLong(coll2) === false, 'Fit: any long? reads the list');
  // Fit: shorten prompt / apply / recheck / final
  const SP = (await run(wf, 'Fit: shorten prompt', { input: coll }))[0].json;
  const sch = SP.body.response_format.json_schema.schema;
  ok(Object.keys(sch.properties).join() === 'EN:H1:6,EN:H2:6' && SP.body.messages[1].content.includes('line ENH16'), 'shorten schema keyed LANG:H:L, line in the prompt');
  const sa = (await run(wf, 'Fit: shorten apply', { nodes: { 'Fit: shorten prompt': SP }, input: { choices: [{ message: { content: JSON.stringify({ 'EN:H1:6': { line: 'short a', back: '' }, 'EN:H2:6': { line: 'line ENH26', back: '' } }) } }], usage: { cost: 0.002 } } }))[0].json;
  ok(sa.hooks[0].lines['6'] === 'short a' && sa.lint_body.texts.join() === 'short a' && sa.lint_body.langs.join() === 'EN', 'shorter line applied and sent to lint');
  ok(sa.dropped_lines.some((d) => d.hook === 'H2' && d.length_s === 6) && !sa.hooks[1].lines['6'], 'a line the model did not shorten is dropped');
  // Fit: judge prompt — the shorter rewrites meet the LLM judge (final review 12-03: they went to the word list only)
  const judgeAns = (o, cost = 0) => ({ choices: [{ message: { content: JSON.stringify(o) } }], usage: { cost } });
  const fjp = (await run(wf, 'Fit: judge prompt', { nodes: { 'Fit: shorten apply': sa }, input: { hits: [[]] } }))[0].json;
  const jsch = fjp.body.response_format.json_schema.schema;
  ok(fjp.fit_judge_ids.join() === 'EN:H1:6' && Object.keys(jsch.properties).join() === 'EN:H1:6' && jsch.properties['EN:H1:6'].required.join() === 'ok'
    && fjp.body.messages[1].content.includes('short a') && fjp.body.messages[1].content.includes('Talk to a clinician from home'), 'a clean rewrite goes to the judge with the approved claims');
  const jph = (await run(wf, 'Fit: judge prompt', { nodes: { 'Fit: shorten apply': sa }, input: { hits: [['bad']] } }))[0].json;
  ok(jph.fit_judge_ids.length === 0 && !('body' in jph), 'a word-list hit is dropped without asking the judge');
  const anyJudge = new Function('$json', 'return (' + wf.nodes.find((n) => n.name === 'Fit: anything to judge?').parameters.conditions.conditions[0].leftValue.replace(/^=\{\{/, '').replace(/\}\}$/, '') + ');');
  ok(anyJudge(fjp) === true && anyJudge(jph) === false, 'Fit: anything to judge? reads the id list');
  const rcNodes = (hits, ids) => ({ 'Fit: shorten apply': sa, 'Fit: lint': { hits }, 'Fit: judge prompt': { fit_judge_ids: ids } });
  const rc = await run(wf, 'Fit: recheck list', { nodes: rcNodes([[]], ['EN:H1:6']), input: judgeAns({ 'EN:H1:6': { ok: true } }, 0.003) });
  ok(rc[0].json.carry.llm_usd === sa.llm_usd + 0.003, 'the judge call is costed');
  const rj = await run(wf, 'Fit: recheck list', { nodes: rcNodes([[]], ['EN:H1:6']), input: judgeAns({ 'EN:H1:6': { ok: false } }) });
  ok(rj.length === 1 && rj[0].json.empty === true && !rj[0].json.carry.hooks[0].lines['6'] && rj[0].json.carry.dropped_lines.some((d) => d.hook === 'H1' && /judge/.test(d.reason)), 'a rewrite the judge fails is dropped');
  const rn = await run(wf, 'Fit: recheck list', { nodes: rcNodes([[]], ['EN:H1:6']), input: judgeAns({}) });
  ok(rn[0].json.empty === true, 'no judge answer for a rewrite: dropped (fail closed)');
  ok(/fit judge: the model did not return JSON/.test(await throws(run(wf, 'Fit: recheck list', { nodes: rcNodes([[]], ['EN:H1:6']), input: { choices: [{ message: { content: 'nope' } }] } }))), 'a judge answer that is not JSON stops the run');
  ok(rc.length === 1 && rc[0].json.body.version === 'H1_6S_9X16' && rc[0].json.carry.hooks[0].lines['6'] === 'short a', 'clean rewrite goes to /fit again');
  const rh = await run(wf, 'Fit: recheck list', { nodes: rcNodes([['bad']], []), input: jph });
  ok(rh.length === 1 && rh[0].json.empty === true && rh[0].json.carry.dropped_lines.some((d) => d.hook === 'H1' && /bad/.test(d.reason)) && !rh[0].json.carry.hooks[0].lines['6'], 'a rewrite that hits the word list is dropped; one marker item keeps the flow alive');
  // a shortened market line brings a new back-translation: it is linted in English and a hit drops the line
  const SPM = { run_id: 'r1', voice_mode: 'stub', llm_usd: 0, hooks: [], dropped_lines: [], market_lines: { DE: { H1: { line: 'eine lange Zeile hier', back: 'a long line here' } } },
    fit_long: [{ lang: 'DE', hook: 'H1', length_s: 15, line: 'eine lange Zeile hier', ratio: 1.2 }] };
  const sm = (await run(wf, 'Fit: shorten apply', { nodes: { 'Fit: shorten prompt': SPM }, input: { choices: [{ message: { content: JSON.stringify({ 'DE:H1:15': { line: 'kurz', back: 'short, with medication' } }) } }] } }))[0].json;
  ok(sm.lint_body.texts.join('|') === 'kurz|short, with medication' && sm.lint_body.langs.join() === 'DE,EN' && sm.lint_back_of.join() === '0', 'the new back-translation goes to lint in English');
  const rm = await run(wf, 'Fit: recheck list', { nodes: { 'Fit: shorten apply': sm, 'Fit: lint': { hits: [[], ['medication']] }, 'Fit: judge prompt': { fit_judge_ids: [] } }, input: {} });
  const jpm = (await run(wf, 'Fit: judge prompt', { nodes: { 'Fit: shorten apply': { ...sm, rulebook: S.rulebook } }, input: { hits: [[], []] } }))[0].json;
  ok(jpm.fit_judge_ids.join() === 'DE:H1:15' && /kurz[\s\S]*back-translation: short, with medication/.test(jpm.body.messages[1].content), 'a shortened market line is judged with its back-translation');
  ok(rm.length === 1 && rm[0].json.empty === true && !rm[0].json.carry.market_lines.DE.H1 && rm[0].json.carry.dropped_lines.some((d) => /medication/.test(d.reason)), 'a back-translation hit drops the shortened line');
  const fin = (await run(wf, 'Fit: final', { nodes: { 'Fit: shorten apply': sa, 'Markets: get matrix': M }, inputs: [{ ...rc[0].json, fit: { verdict: 'long', ratio: 1.2 } }] }))[0].json;
  ok(fin.dropped_lines.some((d) => d.hook === 'H1' && d.reason === 'voice-over 1.2x its slot after one shorter rewrite') && !fin.hooks[0].lines['6'] && !('carry' in fin) && !('lint_body' in fin) && !('fit_long' in fin), 'still long after the rewrite: dropped, scratch removed');
  const fin2 = (await run(wf, 'Fit: final', { nodes: { 'Fit: shorten apply': sa, 'Markets: get matrix': M }, inputs: [{ ...rc[0].json, fit: { verdict: 'fits', ratio: 0.9, readback: 'ok' } }] }))[0].json;
  ok(fin2.llm_usd === sa.llm_usd + 0.003, 'final keeps the judge cost');
  ok(fin2.hooks[0].lines['6'] === 'short a' && fin2.fit.H1_6S_1X1.verdict === 'fits' && fin2.fit.H1_6S_16X9.ratio === 0.9, 'a fit after the rewrite is kept and recorded');
  const fin3 = (await run(wf, 'Fit: final', { nodes: { 'Fit: shorten apply': sa, 'Markets: get matrix': M }, inputs: [{ ...rh[0].json }] }))[0].json;
  ok(fin3.dropped_lines.length === sa.dropped_lines.length + 1 && !('empty' in fin3), 'empty recheck: final passes the state on');
  const to = (from, out = 0) => ((wf.connections[from] || {}).main[out] || []).map((c) => c.node).join();
  ok(to('Fit: lint') === 'Fit: judge prompt' && to('Fit: judge prompt') === 'Fit: anything to judge?' && to('Fit: anything to judge?', 0) === 'Fit: judge (LLM)'
    && to('Fit: anything to judge?', 1) === 'Fit: recheck list' && to('Fit: judge (LLM)') === 'Fit: recheck list', 'lint -> judge -> recheck, skipping the judge when nothing is left');
  const jl = wf.nodes.find((n) => n.name === 'Fit: judge (LLM)');
  ok(jl.parameters.url === wf.nodes.find((n) => n.name === 'Fit: shorten (LLM)').parameters.url && jl.credentials.openAiApi.name === 'Nous', 'the judge calls the same model endpoint');
  // Disclaimer: must match the rulebook — the media service's rulebook must be the brief's brand folder, and every ticked market needs its disclaimer
  const DIS = 'Not medical advice.';
  const RS = { brief: { disclaimer: DIS }, brand_dir: 'brands/weight', markets: ['en-AU', 'de-DE'] };
  const RB = { brand: 'Merra', disclaimer: DIS, brand_dir: 'brands/weight', markets: { DE: { banned: [], disclaimer: 'Keine medizinische Beratung.' } } };
  const dm = (st, rb) => run(wf, 'Disclaimer: must match the rulebook', { nodes: { 'Run: restore': st }, input: rb });
  ok((await dm(RS, RB))[0].json.rulebook.brand === 'Merra', 'matching brand folder and market disclaimers pass');
  ok(/brand folder/i.test(await throws(dm(RS, { ...RB, brand_dir: 'brand' }))), 'a media service on another brand folder stops the run');
  ok(/brand folder/i.test(await throws(dm({ ...RS, brand_dir: 'brand' }, RB))), 'a brief on the default folder against the weight rulebook stops the run');
  ok(/ja-JP/.test(await throws(dm({ ...RS, markets: ['en-AU', 'ja-JP'] }, RB))), 'a ticked market without a disclaimer in the rulebook stops the run');
  ok((await dm({ ...RS, brand_dir: undefined, markets: ['en-AU'] }, { ...RB, brand_dir: 'brand' }))[0].json.disclaimer === DIS, 'an older state with no brand_dir means the default folder');
  // Brand folder field
  const bf = wf.nodes.find((n) => n.name === 'Brief form').parameters.formFields.values.find((f) => f.fieldLabel === 'Brand folder');
  ok(bf.fieldType === 'dropdown' && bf.fieldOptions.values.map((o) => o.option).join() === 'brand,brands/weight' && !bf.requiredField, 'Brand folder dropdown');
  const bd = async (v) => (await run(wf, 'Run: ids and brief', { input: { Brand: 'M', Product: 'p', Offer: 'o', 'Key message 1': 'a', 'Key message 2': 'b', 'Key message 3': 'c', 'Shot list': 'S1', 'Source clip link': 'https://example.com/a.mp4', ...(v ? { 'Brand folder': v } : {}) } }))[0].json.brand_dir;
  ok(await bd() === 'brand' && await bd('brands/weight') === 'brands/weight' && await bd('../x') === 'brand', 'brand_dir: default brand, weight, anything else falls back');
  // Fit: result / result 2 pair the loop item with the answer: they must run once for each item
  for (const nm of ['Fit: result', 'Fit: result 2']) ok(wf.nodes.find((n) => n.name === nm).parameters.mode === 'runOnceForEachItem', nm + ' runs once for each item');
  const loopItem = { lang: 'EN', hook: 'H1', length_s: 6, line: 'x', body: { version: 'H1_6S_9X16' } };
  let fr = (await run(wf, 'Fit: result', { nodes: { 'Fit: loop': loopItem }, input: { statusCode: 200, body: { verdict: 'long', ratio: 1.3, readback: 'ok' } } })).json;
  ok(fr.fit.verdict === 'long' && fr.hook === 'H1', 'Fit: result keeps the answer');
  fr = (await run(wf, 'Fit: result 2', { nodes: { 'Fit: loop 2': loopItem }, input: { error: { message: 'timeout of 900000ms exceeded' } } })).json;
  ok(fr.fit.verdict === 'error' && /timeout/.test(fr.fit.error), 'a timeout (continueRegularOutput error item) becomes an error verdict');
  for (const nm of ['Fit: POST /fit', 'Fit: POST /fit 2']) ok(wf.nodes.find((n) => n.name === nm).onError === 'continueRegularOutput', nm + ' continues on error');
  // QA: merge reads the end card back ignoring case, spacing and punctuation: a Japanese end card wraps mid-word and the
  // read-back keeps the line break as a space ("ケアプ ラン", dry run 107); a wrong character still fails
  const JA_DISC = 'すべてのご相談は医療者が確認します。ケアプランは人によって異なります。';
  const qaItem = { version: 'H1_15S_9X16_JA', hook: 'H1', length_s: 15, fmt: '9X16', lang: 'JA', market: 'ja-JP', line: 'x', back: 'y', disclaimer: JA_DISC,
    render: { reasons: [], file: 'runs/r1/renders/H1_15S_9X16_JA.mp4', log: {} }, check: { passed: true, reasons: [], measured: {} },
    transcribe: { passed: true, reasons: [], wer: 0, banned: [], text: '' }, end_card: { file: 'f.jpg' } };
  const readAs = async (t) => (await run(wf, 'QA: merge', { nodes: { 'QA: vision prompt': qaItem, 'Run: state for 12b': { disclaimer: 'English' } },
    input: { choices: [{ message: { content: JSON.stringify({ text: t }) } }] } })).json;
  ok((await readAs('すべてのご相談は医療者が確認します。ケアプ ランは人によって異なります。')).qa.passed, 'a JA end card read back with a line-break space matches');
  ok(!(await readAs('すべてのご相談は医師が確認します。ケアプランは人によって異なります。')).qa.passed, 'a JA end card with another word fails');
  qaItem.disclaimer = 'A clinician assesses every request. Care plans differ from person to person.';
  ok((await readAs('a clinician assesses every request care plans differ from person to person')).qa.passed, 'EN: case and punctuation ignored');
  const names = new Set(wf.nodes.map((n) => n.name));
  ok(Object.entries(wf.connections).every(([k, v]) => names.has(k) && v.main.every((o) => o.every((t) => names.has(t.node)))), 'every connection points at a node');
  process.exit(fails ? 1 : 0);
})();
