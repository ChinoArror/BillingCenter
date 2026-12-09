import assert from 'node:assert/strict';
import test from 'node:test';
import { runGeneration } from '../src/ai/gateway.mjs';

const model = { model_code:'text-fixture', provider_model:'gemini-fixture', max_input_bytes:512,
  max_output_tokens:64, reserve_units:500, input_cost_per_mtok:1_000_000, output_cost_per_mtok:1_000_000, rate_rpm:20, rate_tpm:2000, rate_rpd:100, project_code:'fixture' };
const input = { input:'fixture input', model_code:model.model_code, operation_id:'fixture-test-ai-01' };
const frame = value => `data: ${JSON.stringify(value)}\n\n`;

function setup() {
  const calls = [];
  let started = false;
  return { calls, options: {
    async quota(route, body) {
      calls.push([route, body]);
      const duplicate = started;
      if (route === 'admit') started = true;
      return Response.json({ state: route === 'admit' ? 'reserved' : 'settled', duplicate });
    },
    async rate() { return Response.json({ accepted:true }); },
    async provider(_model,_input,stream) {
      calls.push(['provider',stream]);
      const payload = { candidates:[{content:{parts:[{text:'Hello — there'}]}}], usageMetadata:{totalTokenCount:37} };
      return stream ? new Response(frame(payload),{headers:{'content-type':'text/event-stream'}}) : Response.json(payload);
    },
  } };
}

test('AI generation consumes authoritative final usage once and never redispatches the same operation', async () => {
  const f = setup();
  const first = await runGeneration(f.options, model, input, false);
  assert.deepEqual(await first.json(), {request_id:input.operation_id,text:'Hello — there',usage:{total_tokens:37,billed_units:37}});
  assert.equal((await runGeneration(f.options, model, input, false)).status,409);
  assert.deepEqual(f.calls.filter(([route])=>route==='settle').map(([,b])=>b.actual),[37]);
  assert.equal(f.calls.filter(([route])=>route==='provider').length,1);
});

test('stream presents only public text and does not confirm completion when usage is absent', async () => {
  const f = setup();
  const first = await runGeneration(f.options,model,input,true);
  const text = await first.text();
  assert.match(text,/"type":"delta".*Hello — there/);
  assert.match(text,/"type":"end"/);
  assert.doesNotMatch(text,/totalTokenCount|usageMetadata/);
  const missing = setup();
  missing.options.provider = async () => new Response(frame({candidates:[{content:{parts:[{text:'partial'}]}}]}),
    {headers:{'content-type':'text/event-stream'}});
  const ended = await runGeneration(missing.options, model, input, true);
  assert.match(await ended.text(),/"code":"settlement_pending"/);
  assert.ok(missing.calls.every(([route])=>route!=='settle'));
});

test('AuthCenter risk review runs only when the gateway is enabled, with a valid request and a configured alias', async () => {
  const { internalRiskReview } = await import('../src/ai/gateway.mjs');
  const body = { model_code:'risk-review', operation_id:'risk-0123456789abcdef', input:'{"event":"signin"}' };
  assert.equal((await internalRiskReview({ AI_GATEWAY_ENABLED:'false' }, body)).status, 503);
  const env = { AI_GATEWAY_ENABLED:'true', PROVIDER_RATE:{}, GEMINI_API_KEY:'fixture', GEMINI_PROJECT_CODE:'fixture',
    DB:{ prepare:()=>({ bind:()=>({ first:async()=>null }) }) } };
  assert.equal((await internalRiskReview(env, { ...body, operation_id:'short' })).status, 400);
  assert.equal((await internalRiskReview(env, { ...body, input:'x'.repeat(9000) })).status, 400);
  const missing = await internalRiskReview(env, body);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'model_unavailable');
});
