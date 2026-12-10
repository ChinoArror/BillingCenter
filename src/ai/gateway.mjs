import { accountPrincipal, apiError, noStore, validWriteOrigin } from '../account-session.mjs';
import { readJsonBody } from '../json-body.mjs';
import { userQuotaCall } from '../quota/user-quota.mjs';
import { trackQuotaSubject } from '../quota/project.mjs';
import { recordAiUsage } from '../usage-analytics.mjs';

const paths = new Set(['/v1/models', '/v1/ai/generate', '/v1/ai/stream']);
const safeId = /^[A-Za-z0-9_-]{12,128}$/;
const safeModel = /^[a-z][a-z0-9_.-]{0,95}$/;
const liveSubscription = "('active','trialing','past_due')";
// AI usage is measured in US dollars: 1 AI credit = US$1 = 1,000,000 quota units. A request is charged its provider
// cost from the alias token prices (micro-dollars per million tokens), so plan windows and credits count dollars.
// Legacy weighting by tokens (usage_weight) no longer affects what is charged.
export const weighted = (tokens, model) => Math.ceil(tokens * (model.usage_weight ?? 100) / 100);
export const priced = model => model.input_cost_per_mtok != null && model.output_cost_per_mtok != null;
/** Quota units (micro-dollars) a request with this usage costs. */
export const charge = (usage, model) => usageCost(usage, model) ?? 0;
// Cost in micro-dollars, from the per-million-token prices entered in AdminDash.
export function usageCost(usage, model) {
  if (!usage || (model.input_cost_per_mtok == null && model.output_cost_per_mtok == null)) return null;
  const inputPrice = model.input_cost_per_mtok ?? 0;
  const outputPrice = model.output_cost_per_mtok ?? 0;
  const inputTokens = usage.input ?? 0;
  const outputTokens = (usage.output ?? 0) + (usage.thinking ?? 0);
  // Tokens in the total that the provider did not attribute (no breakdown, tool use) are charged at the higher price.
  const unattributed = Math.max(0, (usage.total ?? 0) - inputTokens - outputTokens);
  return Math.ceil((inputTokens * inputPrice + outputTokens * outputPrice + unattributed * Math.max(inputPrice, outputPrice)) / 1_000_000);
}
const rejectedByProvider = new Set([400,401,403,404,429]);
const encoder = new TextEncoder();
const eventFrame = value => encoder.encode('data: ' + JSON.stringify(value) + '\n\n');

function publicOutput(data) {
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts;
  const text = Array.isArray(parts) ? parts.filter(part => typeof part.text === 'string' && !part.thought).map(part => part.text).join('') : '';
  const metadata = data?.usageMetadata;
  const count=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
  const total=count(metadata?.totalTokenCount);
  return { text, usage:total===null ? null : {total,input:count(metadata.promptTokenCount),
    output:count(metadata.candidatesTokenCount),cached:count(metadata.cachedContentTokenCount),thinking:count(metadata.thoughtsTokenCount)} };
}

async function* vendorFrames(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const delimiter = /\r?\n\r?\n/u;
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary = delimiter.exec(buffer);
      while (boundary) {
        if (boundary.index > 1_048_576) throw new Error('Provider event too large');
        const lines = buffer.slice(0, boundary.index).split(/\r?\n/u);
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (data) yield JSON.parse(data);
        boundary = delimiter.exec(buffer);
      }
      if (buffer.length > 1_048_576 || (done && buffer.trim())) throw new Error('Invalid provider stream');
      if (done) return;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function clientStream(response, id, settle, record, abort, release = async () => {}) {
  async function* safelyStream() {
    yield { type:'start', request_id:id };
    let usage = null;
    try {
      for await (const item of vendorFrames(response)) {
        if (item?.error) throw new Error('Provider rejected stream');
        const chunk = publicOutput(item);
        if (chunk.usage !== null) {
          if (usage !== null && chunk.usage.total < usage.total) throw new Error('Cumulative usage regressed');
          usage = chunk.usage;
        }
        if (chunk.text) yield { type:'delta', request_id:id, text:chunk.text };
      }
      if (usage === null || !await settle(usage)) throw new Error('Final usage unavailable');
      await record('succeeded',usage);
      await release(usage);
      yield { type:'end', request_id:id };
    } catch {
      await record('unknown',usage);
      await release(usage);
      yield { type:'error', request_id:id, code:'settlement_pending', retryable:false };
    }
  }
  const frames = safelyStream();
  return new Response(new ReadableStream({
    async pull(controller) {
      const next = await frames.next();
      if (next.done) controller.close();
      else controller.enqueue(eventFrame(next.value));
    },
    async cancel() {
      abort?.abort();
      await frames.return();
      await record('unknown');
      await release(null);
    },
  }), { headers: { ...noStore, 'content-type':'text/event-stream; charset=utf-8' } });
}

export async function runGeneration(deps, model, input, stream, abort) {
  const id = input.operation_id;
  const size = encoder.encode(input.input).byteLength;
  if (!size || size > model.max_input_bytes) return apiError('model_input_limit', 400);
  // Without token prices a request can't be charged in dollars: such an alias isn't served.
  if (!priced(model)) return apiError('model_not_priced', 503);
  // Reserve the reviewed upper bound before starting the externally billable request.
  const reservation = await deps.quota('admit', { id, units:model.reserve_units });
  if (!reservation.ok) return reservation;
  if ((await reservation.json()).duplicate) return apiError('ai_operation_already_started', 409);
  // Billed units are the request's cost in micro-dollars; failures bill zero and unknown outcomes stay unbilled until reconciled.
  const record=async (status,usage,billed)=>{
    const units = billed ?? (status === 'succeeded' && usage ? charge(usage, model) : billed);
    if (deps.record) await deps.record(status,usage,units).catch(()=>{});
  };
  const release = async usage => { if (deps.release) await deps.release(usage?.total ?? null, usageCost(usage, model)).catch(()=>{}); };
  const settle = async usage => {
    const actual = usage === 0 ? 0 : charge(usage, model);
    if (actual > model.reserve_units) return false;
    return (await deps.quota('settle', { id, actual })).ok;
  };
  try {
    const limiter = await deps.rate(model, Math.max(1, size));
    if (!limiter.ok) {
      await settle(0);
      await record('failed',null,0);
      return limiter.status === 429 ? apiError((await limiter.json().catch(() => ({}))).code ?? 'provider_rate_limited', 429) : limiter;
    }
  } catch {
    await settle(0);
    await record('failed',null,0);
    return apiError('provider_rate_unavailable',503);
  }
  try {
    const upstream = await deps.provider(model,input.input,stream,abort?.signal);
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      if (rejectedByProvider.has(upstream.status)) await settle(0);
      await record(rejectedByProvider.has(upstream.status)?'failed':'unknown', null, rejectedByProvider.has(upstream.status) ? 0 : undefined);
      await release(rejectedByProvider.has(upstream.status) ? { total: 0 } : null);
      return apiError(upstream.status === 429 ? 'provider_rate_limited' : 'provider_unavailable', upstream.status === 429 ? 429 : 503);
    }
    if (stream) {
      if (!upstream.body || !/^text\/event-stream(?:;|$)/i.test(upstream.headers.get('content-type') ?? '')) {
        await upstream.body?.cancel().catch(() => {});
        await record('unknown');
        await release(null);
        return apiError('settlement_pending', 503);
      }
      return clientStream(upstream,id,settle,record,abort,release);
    }
    const output = publicOutput(await upstream.json());
    if (output.usage === null || !await settle(output.usage)) {
      await record('unknown',output.usage);
      await release(output.usage);
      return apiError('settlement_pending', 503);
    }
    await record('succeeded',output.usage);
    await release(output.usage);
    return Response.json({ request_id:id, text:output.text, usage:{ total_tokens:output.usage.total, billed_units:charge(output.usage, model) } },{ headers:noStore });
  } catch { await record('unknown'); await release(null); return apiError('settlement_pending', 503); }
}

async function appAiPrincipal(request,env,app) {
  const bearer=request.headers.get('authorization') ?? '';
  const service=request.headers.get('x-aryuki-service-authorization') ?? '';
  if (!env.AUTH_SERVICE || !/^Bearer [A-Za-z0-9._~-]{1,4096}$/.test(bearer)
      || !/^Bearer [A-Za-z0-9._~-]{24,512}$/.test(service)) return apiError('authentication_required',401);
  const check=await env.AUTH_SERVICE.fetch(new Request(new URL('/v2/auth/introspect',env.AUTH_SERVER_ORIGIN),{
    method:'POST',headers:{authorization:bearer,'x-aryuki-service-authorization':service,'content-type':'application/json'},
    body:JSON.stringify({client_id:app,required_scope:'ai:generate'}),redirect:'manual',signal:AbortSignal.timeout(6000),
  }));
  if (check.status===401 || check.status===403) return apiError('ai_access_denied',403);
  if (!check.ok) return apiError('ai_unavailable',503);
  const result=await check.json();
  // The Owner account ('admin') may use App AI; its allowance is the one set in Billing (owner_allowance).
  if (result.active!==true || result.client_id!==app || typeof result.sub!=='string' || !result.sub) return apiError('ai_access_denied',403);
  return {userUuid:result.sub,bearer:true};
}

// Every alias pointing at the same project + upstream model shares one limiter object.
function limiter(env, model) {
  return env.PROVIDER_RATE.get(env.PROVIDER_RATE.idFromName(JSON.stringify([model.project_code,model.provider_model])));
}

async function rate(env, model, units, admission) {
  const estimated = usageCost({ input: units, output: model.max_output_tokens, thinking: 0 }, model);
  return limiter(env, model).fetch(new Request('https://rate.internal/admit',{ method:'POST', body:JSON.stringify({
    id:admission, input_units:units, rpm:model.rate_rpm, tpm:model.rate_tpm, rpd:model.rate_rpd, concurrency:model.concurrency ?? undefined,
    daily_token_cap:model.daily_token_cap ?? undefined, daily_cost_cap:model.daily_cost_cap ?? undefined,
    ...(estimated === null ? {} : { estimated_cost: estimated }),
  }) }));
}

async function releaseAdmission(env, model, admission, tokens, cost) {
  await limiter(env, model).fetch(new Request('https://rate.internal/release',{ method:'POST', body:JSON.stringify({ id:admission, tokens, cost }) }));
}

// Alias availability: optional App allow-list, and optional subscription plans the user must hold.
async function modelAvailable(env, model, app, userUuid) {
  const apps = model.app_ids_json ? JSON.parse(model.app_ids_json) : null;
  if (apps && !apps.includes(app)) return false;
  const plans = model.plan_ids_json ? JSON.parse(model.plan_ids_json) : null;
  if (!plans) return true;
  if (!plans.length) return false;
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM subscriptions WHERE user_uuid=? AND status IN ${liveSubscription}
    AND plan_id IN (SELECT value FROM json_each(?)) LIMIT 1`).bind(userUuid, JSON.stringify(plans)).first();
  return Boolean(row);
}

function gemini(env, model, input, stream, signal) {
  if (!/^gemini-[A-Za-z0-9._-]+$/u.test(model.provider_model) || model.project_code !== env.GEMINI_PROJECT_CODE) throw new Error('Invalid model deployment');
  // Thinking tokens are billed by the provider; they count toward usage and are never returned as text.
  const path = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model.provider_model}:${path}`, {
    method:'POST', redirect:'manual', headers:{ 'content-type':'application/json','x-goog-api-key':env.GEMINI_API_KEY },
    body:JSON.stringify({ contents:[{ role:'user', parts:[{text:input}] }], generationConfig:{ maxOutputTokens:model.max_output_tokens } }),
    signal:AbortSignal.any([AbortSignal.timeout(stream ? 90_000 : 30_000), ...(signal ? [signal] : [])]),
  });
}

export async function aiRoute(path, request, env, ingress) {
  if (!paths.has(path)) return null;
  if (env.AI_GATEWAY_ENABLED !== 'true' || !env.PROVIDER_RATE || !env.USER_QUOTA || !env.GEMINI_API_KEY || !env.GEMINI_PROJECT_CODE) {
    return apiError('ai_unavailable', 503);
  }
  const list = path === '/v1/models';
  if (request.method !== (list ? 'GET' : 'POST')) return apiError('method_not_allowed',405);
  if (!list && !request.headers.has('authorization') && !validWriteOrigin(request,ingress)) return apiError('invalid_origin',403);
  const selectedApp=request.headers.get('x-aryuki-app-id');
  if (selectedApp && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(selectedApp)) return apiError('invalid_app',400);
  const app=selectedApp || 'billing';
  const principal = selectedApp && selectedApp!=='billing'
    ? await appAiPrincipal(request,env,app).catch(()=>apiError('ai_unavailable',503))
    : await accountPrincipal(request, env, ingress, { allowBearer:true });
  if (principal instanceof Response) return principal;
  if (!list && !principal.bearer && !validWriteOrigin(request,ingress)) return apiError('invalid_origin',403);
  try {
    if (list) {
      const capability = new URL(request.url).searchParams.get('capability');
      if (capability && !['text','stream'].includes(capability)) return Response.json({ items:[] },{ headers:noStore });
      const { results } = await env.DB.prepare(`SELECT model_code, label, app_ids_json, plan_ids_json, usage_weight FROM ai_models
        WHERE enabled = 1 AND project_code = ? ORDER BY model_code`).bind(env.GEMINI_PROJECT_CODE).all();
      const items = [];
      for (const item of results) {
        if (await modelAvailable(env, item, app, principal.userUuid)) items.push({ model_code:item.model_code, label:item.label,
          usage_weight:item.usage_weight, capabilities:['text','stream'] });
      }
      return Response.json({ items },{ headers:noStore });
    }
    const body = await readJsonBody(request, 131072);
    const code = body?.model_code ?? env.GEMINI_DEFAULT_MODEL_CODE;
    if (typeof body?.input !== 'string' || !safeId.test(body.operation_id ?? '') || typeof code !== 'string' || !safeModel.test(code)
        || request.headers.get('idempotency-key') !== body.operation_id) return apiError('invalid_ai_request',400);
    const model = await env.DB.prepare(`SELECT m.*, p.rate_rpm, p.rate_tpm, p.rate_rpd, p.concurrency, p.daily_token_cap, p.daily_cost_cap FROM ai_models m
      JOIN ai_provider_limits p USING(project_code,provider_model) WHERE m.enabled = 1 AND m.model_code = ? AND m.project_code = ?`)
      .bind(code, env.GEMINI_PROJECT_CODE).first();
    if (!model || !/^gemini-[A-Za-z0-9._-]+$/u.test(model.provider_model)) return apiError('model_unavailable',404);
    if (!await modelAvailable(env, model, app, principal.userUuid)) return apiError('model_not_available_for_plan',403);
    await trackQuotaSubject(env, principal.userUuid);
    const control = new AbortController();
    const admission = crypto.randomUUID();
    const deps = { quota:(route, input)=>userQuotaCall(env, principal.userUuid, route, input),
      rate:(p, size)=>rate(env,p,size,admission),
      release:(tokens,cost)=>releaseAdmission(env,model,admission,tokens,cost),
      record:(status,usage,billed)=>recordAiUsage(env.DB,app,principal.userUuid,body.operation_id,model.model_code,status,usage,billed),
      provider:(p,text,stream,signal)=>gemini(env,p,text,stream,AbortSignal.any([request.signal,signal])) };
    return await runGeneration(deps,model,body,path.endsWith('/stream'),control);
  } catch { return apiError('ai_unavailable',503); }
}

// AuthCenter risk review over the private registry binding (AUTH_REGISTRY_SYNC_TOKEN). Runs as the platform
// administrator: no per-user quota (administrator quota is unlimited), but the upstream provider limits still apply.
// Usage is recorded for App 'auth-center'. Input is pseudonymous (no names, emails or IP addresses).
// Aliases AuthCenter can choose for risk review, with what each still needs before a review can run.
export async function internalRiskModels(env) {
  const enabled = env.AI_GATEWAY_ENABLED === 'true' && Boolean(env.PROVIDER_RATE && env.GEMINI_API_KEY && env.GEMINI_PROJECT_CODE);
  const { results } = await env.DB.prepare(`SELECT m.model_code, m.label, m.provider_model, m.enabled,
      m.input_cost_per_mtok IS NOT NULL AND m.output_cost_per_mtok IS NOT NULL AS priced,
      EXISTS (SELECT 1 FROM ai_provider_limits p WHERE p.project_code = m.project_code AND p.provider_model = m.provider_model) AS limited
    FROM ai_models m WHERE m.project_code = ? ORDER BY m.model_code`).bind(env.GEMINI_PROJECT_CODE ?? '').all();
  return Response.json({ gateway_enabled: enabled, items: results.map(r => ({ model_code: r.model_code, label: r.label, provider_model: r.provider_model,
    ready: Boolean(r.enabled && r.priced && r.limited), enabled: Boolean(r.enabled), priced: Boolean(r.priced), limited: Boolean(r.limited) })) },
    { headers: { 'cache-control': 'no-store' } });
}

export async function internalRiskReview(env, body) {
  if (env.AI_GATEWAY_ENABLED !== 'true' || !env.PROVIDER_RATE || !env.GEMINI_API_KEY || !env.GEMINI_PROJECT_CODE) return apiError('ai_unavailable', 503);
  const code = body?.model_code;
  if (typeof body?.input !== 'string' || !body.input || body.input.length > 8192 || !safeId.test(body?.operation_id ?? '')
      || typeof code !== 'string' || !safeModel.test(code)) return apiError('invalid_ai_request', 400);
  try {
    const model = await env.DB.prepare(`SELECT m.*, p.rate_rpm, p.rate_tpm, p.rate_rpd, p.concurrency, p.daily_token_cap, p.daily_cost_cap FROM ai_models m
      JOIN ai_provider_limits p USING(project_code,provider_model) WHERE m.enabled = 1 AND m.model_code = ? AND m.project_code = ?`)
      .bind(code, env.GEMINI_PROJECT_CODE).first();
    if (!model || !/^gemini-[A-Za-z0-9._-]+$/u.test(model.provider_model)) return apiError('model_unavailable', 404);
    const admission = crypto.randomUUID();
    const deps = {
      quota: async () => Response.json({ ok: true, duplicate: false }),
      rate: (p, size) => rate(env, p, size, admission),
      release: (tokens, cost) => releaseAdmission(env, model, admission, tokens, cost),
      record: (status, usage, billed) => recordAiUsage(env.DB, 'auth-center', 'admin', body.operation_id, model.model_code, status, usage, billed),
      provider: (p, text, stream, signal) => gemini(env, p, text, false, signal),
    };
    return await runGeneration(deps, model, body, false, new AbortController());
  } catch { return apiError('ai_unavailable', 503); }
}
