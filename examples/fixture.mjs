// Synthetic server shared by the SDK examples and tests. No external calls.
export function createFixture() {
  const requests = [];
  let cancellations = 0;
  const fetch = async request => {
    const url = new URL(request.url);
    const path = url.pathname;
    const body = request.method === 'POST' ? await request.json() : null;
    requests.push({path, method:request.method, operationId:body?.operation_id});
    const access = request.headers.get('authorization');
    const service = request.headers.get('x-aryuki-service-authorization');
    if (path === '/v2/auth/token' && service === 'Bearer fixture-service' && body.client_id === 'demo') {
      return Response.json({access_token:'fixture-user', refresh_token:'fixture-refresh', expires_in:900, token_type:'Bearer'});
    }
    if (path === '/v2/auth/revoke' && service === 'Bearer fixture-service') return new Response(null, {status:204});
    if (path === '/api/test-auth/exchange' && body.name === 'fixture-test' && body.target_subapp === 'demo') {
      return Response.json({ok:true, one_time_token_expires_in:60, test_session_ttl_minutes:30, target_subapp:'demo', login_url:'https://fixture.invalid/test-session/consume'});
    }
    if (path === '/api/verify' && url.searchParams.get('app_id') === 'demo' && access === 'Bearer fixture-test-session') {
      return Response.json({valid:true, user:{uuid:'fixture-test', identity_type:'test'}});
    }
    if (access !== 'Bearer fixture-user') {
      return Response.json({code:'unauthorized', request_id:'fixture-401'}, {status:401});
    }
    if (path === '/v1/me/usage') {
      return Response.json({
        session:{remaining_percent:76, resets_at:null, absolute_units:10000},
        weekly:{remaining_percent:42, resets_at:null},
        extra_credits:{available:2500}, allow_extra_usage:true, raw_tokens:123
      });
    }
    if (path === '/v1/me/entitlements') return Response.json({items:[{app_id:'demo', access:true, source:'lifetime'}]});
    if (path === '/v1/models') return Response.json({items:[{model_code:'fixture-model', label:'Fixture model', capabilities:['stream']}]});
    if (path === '/v1/ai/generate') return Response.json({request_id:'fixture-ai', text:'你好'});
    if (path === '/v1/ai/stream') {
      const bytes = new TextEncoder().encode([
        'data: {"type":"start","request_id":"fixture-ai"}',
        'data: {"type":"delta","request_id":"fixture-ai","text":"你好"}',
        'data: {"type":"end","request_id":"fixture-ai"}', ''
      ].join('\r\n\r\n'));
      let offset = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (offset === bytes.length) {
            if (body.operation_id !== 'gen-cancel') controller.close();
            return;
          }
          const chunk = bytes.slice(offset, offset + 5);
          controller.enqueue(chunk);
          offset += chunk.length;
        },
        cancel() { cancellations += 1; }
      });
      return new Response(stream, {headers:{'content-type':'text/event-stream'}});
    }
    const match = /^\/v1\/(?:storage|meters)\/(reserve|commit|release)$/.exec(path);
    if (match && body.operation_id === request.headers.get('idempotency-key')) {
      const states = {reserve:'reserved', commit:'committed', release:'released'};
      return Response.json({operation_id:body.operation_id, state:states[match[1]]});
    }
    return new Response(null, {status:404});
  };
  return {fetch, requests, cancelled: () => cancellations};
}
