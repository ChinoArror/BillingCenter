import { accountPrincipal, apiError, noStore, validWriteOrigin } from '../account-session.mjs';
import { readJsonBody } from '../json-body.mjs';
import { userQuotaCall } from '../quota/user-quota.mjs';
import { trackQuotaSubject } from '../quota/project.mjs';
import { recordAiUsage } from '../usage-analytics.mjs';

const paths = new Set(['/v1/models', '/v1/ai/generate', '/v1/ai/stream']);
const safeId = /^[A-Za-z0-9_-]{12,128}$/;
const safeModel = /^[a-z][a-z0-9_.-]{0,95}$/;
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

function clientStream(response, id, settle, record, abort) {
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
      if (usage === null || !await settle(usage.total)) throw new Error('Final usage unavailable');
      await record('succeeded',usage,usage.total);
      yield { type:'end', request_id:id };
    } catch {
      await record('unknown',usage);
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
    },
  }), { headers: { ...noStore, 'content-type':'text/event-stream; charset=utf-8' } });
}

export async function runGeneration(deps, model, input, stream, abort) {
  const id = input.operation_id;
  const size = encoder.encode(input.input).byteLength;
  if (!size || size > model.max_input_bytes) return apiError('model_input_limit', 400);
  // Reserve the reviewed upper bound before starting the externally billable request.
  const reservation = await deps.quota('admit', { id, units:model.reserve_units });
  if (!reservation.ok) return reservation;
  if ((await reservation.json()).duplicate) return apiError('ai_operation_already_started', 409);
  const record=async (status,usage,billed)=>{
    if (deps.record) await deps.record(status,usage,billed).catch(()=>{});
  };
  const settle = async actual => {
    if (actual > model.reserve_units) return false;
    return (await deps.quota('settle', { id, actual })).ok;
  };
  try {
    const limiter = await deps.rate(model, Math.max(1, size));
    if (!limiter.ok) {
      await settle(0);
      await record('failed',null,0);
      return limiter;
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
      await record(rejectedByProvider.has(upstream.status)?'failed':'unknown');
      return apiError(upstream.status === 429 ? 'provider_rate_limited' : 'provider_unavailable', upstream.status === 429 ? 429 : 503);
    }
    if (stream) {
      if (!upstream.body || !/^text\/event-stream(?:;|$)/i.test(upstream.headers.get('content-type') ?? '')) {
        await upstream.body?.cancel().catch(() => {});
        await record('unknown');
        return apiError('settlement_pending', 503);
      }
      return clientStream(upstream,id,settle,record,abort);
    }
    const output = publicOutput(await upstream.json());
    if (output.usage === null || !await settle(output.usage.total)) {
      await record('unknown',output.usage);
      return apiError('settlement_pending', 503);
    }
    await record('succeeded',output.usage,output.usage.total);
    return Response.json({ request_id:id, text:output.text },{ headers:noStore });
  } catch { await record('unknown'); return apiError('settlement_pending', 503); }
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
  if (result.active!==true || result.client_id!==app || typeof result.sub!=='string' || result.sub==='admin') return apiError('ai_access_denied',403);
  return {userUuid:result.sub,bearer:true};
}

async function rate(env, model, units) {
  const policy = env.PROVIDER_RATE.get(env.PROVIDER_RATE.idFromName(JSON.stringify([model.project_code,model.provider_model])));
  return policy.fetch(new Request('https://rate.internal/admit',{ method:'POST', body:JSON.stringify({
    id:crypto.randomUUID(), input_units:units, rpm:model.rate_rpm, tpm:model.rate_tpm, rpd:model.rate_rpd,
  }) }));
}

function gemini(env, model, input, stream, signal) {
  if (!/^gemini-[A-Za-z0-9._-]+$/u.test(model.provider_model) || model.project_code !== env.GEMINI_PROJECT_CODE) throw new Error('Invalid model deployment');
  const path = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model.provider_model}:${path}`, {
    method:'POST', redirect:'error', headers:{ 'content-type':'application/json','x-goog-api-key':env.GEMINI_API_KEY },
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
  if (principal.userUuid==='admin') return apiError('ai_access_denied',403);
  if (!list && !principal.bearer && !validWriteOrigin(request,ingress)) return apiError('invalid_origin',403);
  try {
    if (list) {
      const capability = new URL(request.url).searchParams.get('capability');
      if (capability && !['text','stream'].includes(capability)) return Response.json({ items:[] },{ headers:noStore });
      const { results } = await env.DB.prepare('SELECT model_code, label FROM ai_models WHERE enabled = 1 AND project_code = ? ORDER BY model_code')
        .bind(env.GEMINI_PROJECT_CODE).all();
      return Response.json({ items:results.map(item=>({ ...item, capabilities:['text','stream'] })) },{ headers:noStore });
    }
    const body = await readJsonBody(request, 131072);
    const code = body?.model_code ?? env.GEMINI_DEFAULT_MODEL_CODE;
    if (typeof body?.input !== 'string' || !safeId.test(body.operation_id ?? '') || typeof code !== 'string' || !safeModel.test(code)
        || request.headers.get('idempotency-key') !== body.operation_id) return apiError('invalid_ai_request',400);
    const model = await env.DB.prepare(`SELECT m.*, p.rate_rpm, p.rate_tpm, p.rate_rpd FROM ai_models m
      JOIN ai_provider_limits p USING(project_code,provider_model) WHERE m.enabled = 1 AND m.model_code = ? AND m.project_code = ?`)
      .bind(code, env.GEMINI_PROJECT_CODE).first();
    if (!model || !/^gemini-[A-Za-z0-9._-]+$/u.test(model.provider_model)) return apiError('model_unavailable',404);
    await trackQuotaSubject(env, principal.userUuid);
    const control = new AbortController();
    const deps = { quota:(route, input)=>userQuotaCall(env, principal.userUuid, route, input),
      rate:(p, size)=>rate(env,p,size),
      record:(status,usage,billed)=>recordAiUsage(env.DB,app,principal.userUuid,body.operation_id,model.model_code,status,usage,billed),
      provider:(p,text,stream,signal)=>gemini(env,p,text,stream,AbortSignal.any([request.signal,signal])) };
    return await runGeneration(deps,model,body,path.endsWith('/stream'),control);
  } catch { return apiError('ai_unavailable',503); }
}
