// Runs the Markets and Fit Code nodes of n8n/workflow.json against fixtures: node tests/n8n_market_nodes.js
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'n8n');
const wf = JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf8'));
const src = (w, name) => w.nodes.find((n) => n.name === name).parameters.jsCode;
const AF = Object.getPrototypeOf(async function () {}).constructor;
async function run(w, name, { nodes = {}, input = {}, binary = null, exec = '77' }) {
  const fn = new AF('$', '$input', '$execution', 'Buffer', src(w, name));
  const ctx = { helpers: { getBinaryDataBuffer: async () => Buffer.from(binary.text), prepareBinaryData: async (b, n) => ({ size: b.length, name: n, text: b.toString() }) } };
  const $ = (n) => { if (!(n in nodes)) throw new Error("Node '" + n + "' hasn't been executed"); return { first: () => ({ json: nodes[n] }), all: () => [{ json: nodes[n] }] }; };
  const $input = { first: () => ({ json: input, binary: binary ? { data: {} } : undefined }), all: () => [{ json: input }] };
  return fn.call(ctx, $, $input, { id: exec }, Buffer);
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
  ok(r.lint_body.texts.length === 4 && r.lint_body.langs.join() === 'DE,DE,JA,JA', 'lint body per language');
  ok(r.market_notes.some((n) => n.includes('DE H2') && n.includes('brackets')), 'a line with brackets is noted');
  // Markets: judge prompt
  const J = (await run(wf, 'Markets: judge prompt', { nodes: { 'Markets: validate': r }, input: { hits: [[], ['bitte'], [], []] } }))[0].json;
  ok(J.body.messages[1].content.includes('DE:H2') && J.body.messages[1].content.includes('Talk to us.') && J.body.messages[1].content.includes('bitte'), 'judge prompt has id, back-translation and hits');
  ok(Object.keys(J.body.response_format.json_schema.schema.properties).join() === 'DE:H1,DE:H2,JA:H1,JA:H2', 'judge schema keyed by market id');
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
  process.exit(fails ? 1 : 0);
})();
