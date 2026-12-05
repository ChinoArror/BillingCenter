import { AwsClient } from 'aws4fetch';
import type { StorageAdapter, StoredPart, ByteRange } from './adapter.js';

const escapeXml = (value:string) => value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const xmlField = (xml:string,key:string) => xml.match(new RegExp(`<${key}>([^<]*)</${key}>`))?.[1]
  .replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');

export interface S3AdapterOptions {
  endpoint:string;
  bucket:string;
  bucketRef:string;
  region:string;
  accessKeyId:string;
  secretAccessKey:string;
  sessionToken?:string;
  conditionalPutAndSignedLengthVerified?:boolean;
}

export class S3CompatibleAdapter implements StorageAdapter {
  readonly provider = 's3';
  readonly modes:readonly ['direct'] | readonly [];
  readonly bucketRef:string;
  private readonly client:AwsClient;
  private readonly root:URL;

  constructor(options:S3AdapterOptions) {
    const endpoint = new URL(options.endpoint);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
        || !/^[A-Za-z0-9][A-Za-z0-9.-]{1,62}$/.test(options.bucket)) throw new TypeError('Invalid S3 endpoint or bucket');
    this.bucketRef = options.bucketRef;
    this.root = new URL(endpoint.pathname.replace(/\/$/,'') + '/' + options.bucket + '/',endpoint);
    this.client = new AwsClient({accessKeyId:options.accessKeyId,secretAccessKey:options.secretAccessKey,
      sessionToken:options.sessionToken,service:'s3',region:options.region,retries:0});
    this.modes = options.conditionalPutAndSignedLengthVerified === true ? ['direct'] : [];
  }
  private url(key:string,params:Record<string,string> = {}) {
    if (!/^[A-Za-z0-9/_-]{1,240}$/.test(key) || key.startsWith('/')) throw new TypeError('Invalid managed object key');
    const url = new URL(key,this.root);
    url.search = new URLSearchParams(params).toString();
    return url;
  }
  private async request(key:string,method:string,params?:Record<string,string>,init:RequestInit = {}) {
    return this.client.fetch(this.url(key,params),{...init,method,redirect:'manual',signal:AbortSignal.timeout(15000)});
  }
  async head(key:string) {
    const response = await this.request(key,'HEAD');
    if (response.status === 404) return null;
    const etag = response.headers.get('etag')?.replace(/^"|"$/g,'');
    const size = Number(response.headers.get('content-length'));
    if (!response.ok || !etag || !Number.isSafeInteger(size) || size < 0) throw new Error('invalid_object_metadata');
    return {size,etag,version:response.headers.get('x-amz-version-id') || etag};
  }
  async get(key:string,range?:ByteRange,etag?:string) {
    const headers = new Headers();
    if (range) headers.set('range',`bytes=${range.offset}-${range.offset+range.length-1}`);
    if (etag) headers.set('if-match',`"${etag}"`);
    const response = await this.request(key,'GET',undefined,{headers});
    return response.status === (range ? 206 : 200) ? response.body : null;
  }
  async delete(key:string) {
    const response = await this.request(key,'DELETE');
    if (!response.ok && response.status !== 404) throw new Error('object_delete_unavailable');
  }
  async createMultipart(key:string) {
    const response = await this.request(key,'POST',{uploads:''});
    const id = xmlField(await response.text(),'UploadId');
    if (!response.ok || !id || id.length > 1024) throw new Error('multipart_initialization_failed');
    return id;
  }
  async listParts(key:string,id:string) {
    const items:StoredPart[] = [];
    let marker = '0';
    for (;;) {
      const response = await this.request(key,'GET',{uploadId:id,'part-number-marker':marker});
      if (!response.ok) throw new Error('multipart_list_unavailable');
      const xml = await response.text();
      for (const entry of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
        const part = Number(xmlField(entry[1],'PartNumber'));
        const size = Number(xmlField(entry[1],'Size'));
        const etag = xmlField(entry[1],'ETag')?.replace(/^"|"$/g,'');
        if (!Number.isSafeInteger(part) || part < 1 || !Number.isSafeInteger(size) || size < 0 || !etag) throw new Error('invalid_multipart_listing');
        items.push({part_number:part,etag,size_bytes:size});
      }
      if (xmlField(xml,'IsTruncated') !== 'true') return items;
      const next = xmlField(xml,'NextPartNumberMarker');
      if (!next || Number(next) <= Number(marker) || items.length > 10_000) throw new Error('invalid_multipart_marker');
      marker = next;
    }
  }
  async completeMultipart(key:string,id:string,parts:StoredPart[]) {
    const xml = '<CompleteMultipartUpload>' + parts.map(p=>`<Part><PartNumber>${p.part_number}</PartNumber><ETag>${escapeXml('"'+p.etag+'"')}</ETag></Part>`).join('')
      + '</CompleteMultipartUpload>';
    const response = await this.request(key,'POST',{uploadId:id},{headers:{'content-type':'application/xml','if-none-match':'*'},body:xml});
    if (!response.ok || /<Error(?:\s|>)/.test(await response.text())) throw new Error('multipart_completion_failed');
  }
  async abortMultipart(key:string,id:string) {
    const response = await this.request(key,'DELETE',{uploadId:id});
    if (!response.ok && response.status !== 404) throw new Error('multipart_abort_unavailable');
  }
  private async presign(key:string,method:string,ttl:number,params:Record<string,string>,headers:Record<string,string>) {
    if (!this.modes.length) throw new Error('direct_transfer_unverified');
    const url = this.url(key,{...params,'X-Amz-Expires':String(ttl)});
    const request = await this.client.sign(url,{method,headers,aws:{signQuery:true,allHeaders:true}});
    return {url:request.url,headers:Object.fromEntries(Object.entries(headers).filter(([name])=>name !== 'content-length'))};
  }
  signPut(key:string,length:number,ttl:number) {
    return this.presign(key,'PUT',ttl,{}, {'content-length':String(length),'if-none-match':'*'});
  }
  signPart(key:string,id:string,part:number,length:number,ttl:number) {
    return this.presign(key,'PUT',ttl,{uploadId:id,partNumber:String(part)},{'content-length':String(length)});
  }
  signGet(key:string,ttl:number) {
    return this.presign(key,'GET',ttl,{'response-content-disposition':'attachment'},{});
  }
}
