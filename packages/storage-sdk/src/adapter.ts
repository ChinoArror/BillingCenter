import type { TransferMode } from '@aryuki-dev/shared-types';

export interface StoredObject { size: number; etag: string; version: string }
export interface StoredPart { part_number:number; etag:string; size_bytes:number }
export interface ByteRange { offset:number; length:number }
export interface SignedTransfer { url:string; headers:Record<string,string> }

export interface StorageAdapter {
  readonly provider:string;
  readonly bucketRef:string;
  readonly modes:readonly TransferMode[];
  put?(key:string, body:ReadableStream<Uint8Array>, length:number):Promise<void>;
  head(key:string):Promise<StoredObject | null>;
  get(key:string, range?:ByteRange, etag?:string):Promise<ReadableStream<Uint8Array> | null>;
  delete(key:string):Promise<void>;
  createMultipart(key:string):Promise<string>;
  uploadPart?(key:string,id:string,part:number,body:ReadableStream<Uint8Array>,length:number):Promise<string>;
  listParts?(key:string,id:string):Promise<StoredPart[]>;
  completeMultipart(key:string,id:string,parts:StoredPart[]):Promise<void>;
  abortMultipart(key:string,id:string):Promise<void>;
  signPut?(key:string,length:number,ttl:number):Promise<SignedTransfer>;
  signPart?(key:string,id:string,part:number,length:number,ttl:number):Promise<SignedTransfer>;
  signGet?(key:string,ttl:number):Promise<SignedTransfer>;
}

interface R2Result {
  size:number;
  etag:string;
  version:string;
  body?:ReadableStream<Uint8Array>;
}
interface Multipart {
  uploadId:string;
  uploadPart(partNumber:number,body:ReadableStream<Uint8Array>):Promise<{partNumber:number;etag:string}>;
  complete(parts:Array<{partNumber:number;etag:string}>):Promise<R2Result>;
  abort():Promise<void>;
}
interface R2Binding {
  put(key:string,body:ReadableStream<Uint8Array>,options:{onlyIf:Headers}):Promise<R2Result|null>;
  head(key:string):Promise<R2Result|null>;
  get(key:string,options:{range?:ByteRange;onlyIf?:{etagMatches:string}}):Promise<R2Result|null>;
  delete(key:string):Promise<void>;
  createMultipartUpload(key:string):Promise<Multipart>;
  resumeMultipartUpload(key:string,uploadId:string):Multipart;
}
type FixedLength = new (length:number) => {readable:ReadableStream<Uint8Array>; writable:WritableStream<Uint8Array>};

export class R2BindingAdapter implements StorageAdapter {
  readonly provider = 'r2';
  readonly modes = ['proxy'] as const;
  constructor(private readonly bucket:R2Binding,readonly bucketRef:string) {}

  private async fixed<T>(body:ReadableStream<Uint8Array>, length:number, store:(data:ReadableStream<Uint8Array>)=>Promise<T>) {
    const Fixed = (globalThis as unknown as {FixedLengthStream:FixedLength}).FixedLengthStream;
    const stream = new Fixed(length);
    const writer = body.pipeTo(stream.writable);
    const [value] = await Promise.all([store(stream.readable),writer]);
    return value;
  }
  async put(key:string, body:ReadableStream<Uint8Array>, length:number) {
    const current = await this.bucket.head(key);
    if (current) throw new Error('object_already_uploaded');
    const written = await this.fixed(body,length,data=>this.bucket.put(key,data,{onlyIf:new Headers({'if-none-match':'*'})}));
    if (!written) throw new Error('object_already_uploaded');
  }
  async head(key:string) {
    const row = await this.bucket.head(key);
    return row ? {size:row.size,etag:row.etag,version:row.version} : null;
  }
  async get(key:string,range?:ByteRange,etag?:string) {
    return (await this.bucket.get(key,{range,...(etag?{onlyIf:{etagMatches:etag}}:{})}))?.body ?? null;
  }
  delete(key:string) { return this.bucket.delete(key); }
  async createMultipart(key:string) { return (await this.bucket.createMultipartUpload(key)).uploadId; }
  async uploadPart(key:string,id:string,part:number,body:ReadableStream<Uint8Array>,length:number) {
    const result = await this.fixed(body,length,data=>this.bucket.resumeMultipartUpload(key,id).uploadPart(part,data));
    return result.etag;
  }
  async completeMultipart(key:string,id:string,parts:StoredPart[]) {
    await this.bucket.resumeMultipartUpload(key,id).complete(parts.map(p=>({partNumber:p.part_number,etag:p.etag})));
  }
  abortMultipart(key:string,id:string) { return this.bucket.resumeMultipartUpload(key,id).abort(); }
}
