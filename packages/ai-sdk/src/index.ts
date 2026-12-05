import { ApiError, checked, requestJson, requireString } from '@aryuki-dev/shared-types';
import type { AiEvent, RequestOptions, Transport } from '@aryuki-dev/shared-types';

export interface GenerateInput { model_code?: string; input: string; operation_id: string }
/** Provider token usage and the quota units billed for the request (tokens x the alias usage weight, rounded up). */
export interface GenerateUsage { total_tokens: number; billed_units: number }
export interface GenerateResult { request_id: string; text: string; usage?: GenerateUsage }

function parseFrame(frame: string): AiEvent | null {
  const lines = frame.split(/\r\n|\r|\n/);
  const values = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''));
  if (!values.length) return null;
  const data = JSON.parse(values.join('\n')) as AiEvent;
  if (!data || typeof data.request_id !== 'string' || !data.request_id) throw new TypeError('Missing request ID');
  if (data.type === 'delta' && typeof data.text === 'string') {
    return {type:data.type, request_id:data.request_id, text:data.text};
  }
  if (data.type === 'error' && typeof data.code === 'string') {
    return {type:data.type, request_id:data.request_id, code:data.code, retryable:data.retryable === true};
  }
  if (data.type === 'start' || data.type === 'end') return {type:data.type, request_id:data.request_id};
  throw new TypeError('Invalid AI event');
}

export class AiClient {
  constructor(private readonly transport: Transport) {}

  generate(input: GenerateInput, options: RequestOptions) {
    return requestJson<GenerateResult>(this.transport, '/v1/ai/generate', 'POST',
      {...options, idempotencyKey:requireString(input.operation_id, 'operation ID')}, input);
  }

  async *stream(input: GenerateInput, options: RequestOptions): AsyncGenerator<AiEvent> {
    const response = await checked(await this.transport.send('/v1/ai/stream', 'POST',
      {...options, idempotencyKey:requireString(input.operation_id, 'operation ID')}, input));
    if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new ApiError(502, 'invalid_stream_response');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const separator = /\r\n\r\n|\r\n\n|\n\r\n|\n\n|\r\r/;
    const cancel = () => { void reader.cancel(options.signal?.reason).catch(() => {}); };
    options.signal?.addEventListener('abort', cancel, {once:true});
    let buffer = '';
    try {
      options.signal?.throwIfAborted();
      for (;;) {
        const {value, done} = await reader.read();
        options.signal?.throwIfAborted();
        buffer += done ? decoder.decode() : decoder.decode(value, {stream:true});
        for (let match = separator.exec(buffer); match; match = separator.exec(buffer)) {
          if (match.index > 1024 * 1024) throw new ApiError(502, 'stream_frame_too_large');
          const frame = parseFrame(buffer.slice(0, match.index));
          buffer = buffer.slice(match.index + match[0].length);
          if (!frame) continue;
          yield frame;
          if (frame.type === 'end' || frame.type === 'error') return;
        }
        if (buffer.length > 1024 * 1024) throw new ApiError(502, 'stream_frame_too_large');
        if (done) throw new ApiError(502, 'stream_truncated');
      }
    } finally {
      options.signal?.removeEventListener('abort', cancel);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
