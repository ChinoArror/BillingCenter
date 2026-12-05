import { ApiError, checked, verifiedOrigin } from '@aryuki-dev/shared-types';
import type { StoragePolicy, StorageUsage, UploadSession } from '@aryuki-dev/shared-types';

type UploadState = 'reserving' | 'uploading' | 'paused' | 'completing' | 'ready' | 'error' | 'canceled';
export interface TransferItem {
  id:string; name:string; sizeBytes:number; transferredBytes:number; speedBytesPerSecond:number;
  state:UploadState; requiresFile?:boolean; errorCode?:string;
}
export interface SavedTransfer {
  id:string; name:string; sizeBytes:number; fingerprint:string; sessionId?:string;
}
export interface TransferPersistence {
  list():Promise<SavedTransfer[]>;
  put(value:SavedTransfer):Promise<void>;
  delete(id:string):Promise<void>;
}
type Entry = {
  view:TransferItem; saved:SavedTransfer; file?:File; controller?:AbortController; work?:Promise<void>;
};
type Signed = {part_number:number|null; url:string; headers:Record<string,string>};
type UploadPart = {part_number:number; etag:string; size_bytes:number};
type Put=(url:URL,body:Blob,headers:Record<string,string>,signal:AbortSignal,progress:(bytes:number)=>void)=>Promise<void>;
type DownloadPlan = {url:string; mode:'direct'|'proxy'};
export interface TransferOptions {
  persistence?:TransferPersistence;
  fetch?:typeof fetch;
  put?:Put;
}

function xhrPut(url:URL,body:Blob,headers:Record<string,string>,signal:AbortSignal,progress:(bytes:number)=>void) {
  return new Promise<void>((resolve,reject)=>{
    signal.throwIfAborted();
    const xhr=new XMLHttpRequest();
    const stop=()=>xhr.abort();
    xhr.open('PUT',url.href);
    for (const [key,value] of Object.entries(headers)) xhr.setRequestHeader(key,value);
    xhr.upload.onprogress=(event)=>progress(event.loaded);
    xhr.onload=()=>xhr.status>=200 && xhr.status<300 ? resolve() : reject(new ApiError(xhr.status,'upload_failed'));
    xhr.onerror=()=>reject(new ApiError(503,'upload_network_error',undefined,true));
    xhr.onabort=()=>reject(signal.reason ?? new DOMException('Upload stopped','AbortError'));
    xhr.onloadend=()=>signal.removeEventListener('abort',stop);
    signal.addEventListener('abort',stop,{once:true});
    xhr.send(body);
  });
}

function wait(ms:number,signal:AbortSignal) {
  return new Promise<void>((resolve,reject)=>{
    signal.throwIfAborted();
    const stop=()=>{ clearTimeout(timer); reject(signal.reason); };
    const timer=setTimeout(()=>{ signal.removeEventListener('abort',stop); resolve(); },ms);
    signal.addEventListener('abort',stop,{once:true});
  });
}

async function fileFingerprint(file:File) {
  const length=64*1024;
  const offsets=[0,Math.floor(file.size/2),Math.max(0,file.size-length)];
  const pieces=await Promise.all(offsets.map(offset=>file.slice(offset,offset+length).arrayBuffer()));
  const descriptor=new TextEncoder().encode(JSON.stringify([file.name,file.size,file.lastModified]));
  const bytes=await new Blob([descriptor,...pieces]).arrayBuffer();
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),value=>value.toString(16).padStart(2,'0')).join('');
}

export class IndexedDbTransfers implements TransferPersistence {
  private readonly database:Promise<IDBDatabase>;
  constructor(namespace:string) {
    this.database=new Promise((resolve,reject)=>{
      const pending=indexedDB.open('aryuki-transfer-'+namespace,1);
      pending.onupgradeneeded=()=>pending.result.createObjectStore('sessions',{keyPath:'id'});
      pending.onsuccess=()=>resolve(pending.result);
      pending.onerror=()=>reject(pending.error);
    });
  }
  private async transaction<T>(mode:IDBTransactionMode,operation:(store:IDBObjectStore)=>IDBRequest<T>) {
    const db=await this.database;
    return new Promise<T>((resolve,reject)=>{
      const tx=db.transaction('sessions',mode);
      const result=operation(tx.objectStore('sessions'));
      tx.oncomplete=()=>resolve(result.result);
      tx.onabort=()=>reject(tx.error ?? result.error);
    });
  }
  list() { return this.transaction('readonly',store=>store.getAll() as IDBRequest<SavedTransfer[]>); }
  async put(value:SavedTransfer) { await this.transaction('readwrite',store=>store.put(value)); }
  async delete(id:string) { await this.transaction('readwrite',store=>store.delete(id)); }
}

export class TransferClient {
  private readonly base:URL;
  private readonly entries=new Map<string,Entry>();
  private readonly listeners=new Set<()=>void>();
  private readonly fetcher:typeof fetch;
  private readonly put:Put;
  private quota?:{limitBytes:number;usedBytes:number;maxFileSizeBytes?:number};

  constructor(origin:string,private readonly options:TransferOptions={}) {
    this.base=verifiedOrigin(origin);
    this.fetcher=options.fetch ?? fetch;
    this.put=options.put ?? xhrPut;
  }
  getItems() { return Array.from(this.entries.values(),entry=>({...entry.view})); }
  getQuota() { return this.quota; }
  subscribe(listener:()=>void) { this.listeners.add(listener); return ()=>this.listeners.delete(listener); }
  private notify() { for (const listener of this.listeners) listener(); }
  private state(entry:Entry,patch:Partial<TransferItem>) {
    entry.view={...entry.view,...patch};
    this.notify();
  }

  private async request<T>(path:string,method='GET',body?:unknown,signal?:AbortSignal,operation?:string) {
    const response=await checked(await this.fetcher(new URL('/v1/storage'+path,this.base),{
      method,body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin',redirect:'error',cache:'no-store',signal,
      headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(operation?{'idempotency-key':operation}:{})},
    }));
    return await response.json() as T;
  }

  async refreshQuota() {
    const [usage,policy]=await Promise.all([this.request<StorageUsage>('/usage'),this.request<StoragePolicy>('/policies')]);
    this.quota={limitBytes:usage.limit_bytes,usedBytes:usage.used_bytes,maxFileSizeBytes:policy.max_file_size_bytes};
    this.notify();
  }

  async restore() {
    const records=await this.options.persistence?.list() ?? [];
    for (const saved of records) {
      if (this.entries.has(saved.id)) continue;
      this.entries.set(saved.id,{saved,view:{id:saved.id,name:saved.name,sizeBytes:saved.sizeBytes,
        transferredBytes:0,speedBytesPerSecond:0,state:'paused',requiresFile:true}});
    }
    this.notify();
  }

  async enqueue(files:readonly File[]) {
    for (const file of files) {
      const id=crypto.randomUUID();
      const saved={id,name:file.name,sizeBytes:file.size,fingerprint:await fileFingerprint(file)};
      const entry:Entry={file,saved,view:{id,name:file.name,sizeBytes:file.size,
        transferredBytes:0,speedBytesPerSecond:0,state:'reserving'}};
      await this.options.persistence?.put(saved);
      this.entries.set(id,entry);
      this.launch(entry);
    }
    this.notify();
  }
  pause(id:string) {
    const entry=this.entries.get(id);
    if (!entry?.controller || !['reserving','uploading'].includes(entry.view.state)) return;
    this.state(entry,{state:'paused',speedBytesPerSecond:0});
    entry.controller.abort();
  }
  async resume(id:string,file?:File) {
    const entry=this.entries.get(id);
    if (!entry || !['paused','error'].includes(entry.view.state)) return;
    await entry.work;
    if (file) {
      if (await fileFingerprint(file)!==entry.saved.fingerprint) {
        this.state(entry,{state:'error',errorCode:'FILE_MISMATCH',requiresFile:true});
        return;
      }
      entry.file=file;
    }
    if (!entry.file) {
      this.state(entry,{state:'paused',requiresFile:true});
      return;
    }
    if (!entry.work) this.launch(entry);
  }
  async cancel(id:string) {
    const entry=this.entries.get(id);
    if (!entry || ['ready','completing','canceled'].includes(entry.view.state)) return;
    this.state(entry,{state:'paused',speedBytesPerSecond:0});
    entry.controller?.abort();
    await entry.work;
    try {
      if (entry.saved.sessionId) await this.request('/uploads/'+entry.saved.sessionId,'DELETE');
      await this.options.persistence?.delete(id);
      this.state(entry,{state:'canceled',requiresFile:false,transferredBytes:0});
    } catch (error) {
      this.state(entry,{state:'error',errorCode:error instanceof ApiError ? error.code.toUpperCase() : 'CANCEL_FAILED'});
    }
  }
  private launch(entry:Entry) {
    const controller=new AbortController();
    entry.controller=controller;
    const signal=controller.signal;
    this.state(entry,{state:'reserving',errorCode:undefined,requiresFile:false});
    entry.work=this.run(entry,signal).catch(error=>{
      if (!signal.aborted) this.state(entry,{state:'error',speedBytesPerSecond:0,
        errorCode:error instanceof ApiError ? error.code.toUpperCase() : 'UPLOAD_FAILED'});
    }).finally(()=>{
      controller.abort();
      entry.controller=undefined;
      entry.work=undefined;
    });
  }

  private async run(entry:Entry,signal:AbortSignal) {
    const file=entry.file!;
    const session=entry.saved.sessionId
      ? await this.request<UploadSession>('/uploads/'+entry.saved.sessionId,'GET',undefined,signal)
      : await this.request<UploadSession>('/uploads','POST',{filename:file.name,size_bytes:file.size},signal,entry.saved.id);
    if (!/^[a-f0-9-]{36}$/.test(session.session_id)) throw new ApiError(502,'invalid_upload_session');
    entry.saved.sessionId=session.session_id;
    await this.options.persistence?.put(entry.saved);
    const route='/uploads/'+session.session_id;
    if (session.state==='uploading') {
      this.state(entry,{state:'uploading'});
      if (session.upload_type==='multipart') await this.multipart(entry,file,session,route,signal);
      else {
        const started=performance.now();
        await this.sendPart(route,session,null,file,signal,loaded=>this.state(entry,{transferredBytes:loaded,
          speedBytesPerSecond:loaded/Math.max(.1,(performance.now()-started)/1000)}));
      }
    } else if (!['completing','commit_pending','ready'].includes(session.state)) throw new ApiError(409,'upload_session_expired');
    this.state(entry,{state:'completing',transferredBytes:file.size,speedBytesPerSecond:0});
    await this.request(route+'/complete','POST',undefined,signal);
    await this.options.persistence?.delete(entry.saved.id);
    this.state(entry,{state:'ready',requiresFile:false});
  }

  private async multipart(entry:Entry,file:File,session:UploadSession,path:string,signal:AbortSignal) {
    if (!Number.isSafeInteger(session.total_parts) || session.total_parts<1 || session.total_parts>10_000
        || !Number.isSafeInteger(session.part_size_bytes) || session.part_size_bytes<1) throw new ApiError(502,'invalid_upload_session');
    const listed=await this.request<{items:UploadPart[]}>(path+'/parts','GET',undefined,signal);
    const lengths=new Map<number,number>();
    const range=(part:number)=>[(part-1)*session.part_size_bytes,Math.min(part*session.part_size_bytes,file.size)] as const;
    const pending=Array.from({length:session.total_parts},(_,i)=>i+1).filter(part=>{
      const [start,end]=range(part);
      if (!listed.items.some(item=>item.part_number===part && item.size_bytes===end-start)) return true;
      lengths.set(part,end-start);
      return false;
    });
    const baseline=Array.from(lengths.values()).reduce((sum,bytes)=>sum+bytes,0);
    const started=performance.now();
    const progress=(part:number,loaded:number)=>{
      lengths.set(part,loaded);
      const bytes=Array.from(lengths.values()).reduce((sum,count)=>sum+count,0);
      this.state(entry,{transferredBytes:bytes,speedBytesPerSecond:Math.max(0,bytes-baseline)/Math.max(.1,(performance.now()-started)/1000)});
    };
    const concurrency=Math.max(1,Math.min(16,session.concurrency || 1));
    for (let first=0;first<pending.length;first+=concurrency) {
      signal.throwIfAborted();
      const batch=pending.slice(first,first+concurrency);
      const signed=session.transfer_mode === 'direct'
        ? (await this.request<{transfers:Signed[]}>(path+'/sign','POST',{part_numbers:batch},signal)).transfers : [];
      await Promise.all(batch.map(part=>{
        const [start,end]=range(part);
        return this.sendPart(path,session,part,file.slice(start,end),signal,bytes=>progress(part,bytes),signed.find(item=>item.part_number===part));
      }));
    }
  }
  private async sendPart(path:string,session:UploadSession,part:number|null,file:Blob,signal:AbortSignal,
    progress:(bytes:number)=>void,signed?:Signed) {
    for (let attempt=0;attempt<4;attempt++) {
      signal.throwIfAborted();
      try {
        if (session.transfer_mode==='direct') {
          const transfer=signed ?? (await this.request<{transfers:Signed[]}>(path+'/sign','POST',
            part===null ? {} : {part_numbers:[part]},signal)).transfers.find(item=>item.part_number===part);
          if (!transfer) throw new ApiError(502,'invalid_transfer_instruction');
          const url=new URL(transfer.url);
          if (url.protocol!=='https:' || url.username || url.password) throw new ApiError(502,'invalid_transfer_instruction');
          await this.put(url,file,transfer.headers,signal,progress);
        } else {
          const target=new URL('/v1/storage'+path+(part===null ? '/content' : '/parts/'+part),this.base);
          await this.put(target,file,{},signal,progress);
        }
        progress(file.size);
        return;
      } catch (error) {
        // A lost single PUT response can be resolved by the authenticated complete call.
        if (part===null && error instanceof ApiError && (error.status===409 || error.status===412)) return;
        if (attempt===3 || !(error instanceof ApiError)
            || !(error.status>=500 || [408,429].includes(error.status) || (error.status===403 && session.transfer_mode==='direct'))) throw error;
        signed=undefined;
        await wait(250*2**attempt + Math.random()*200,signal);
      }
    }
  }

  async download(id:string,writer:WritableStream<Uint8Array>,resumption?:{offset:number;etag:string},signal?:AbortSignal) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new TypeError('Invalid file ID');
    const plan=await this.request<DownloadPlan>('/files/'+id+'/download','GET',undefined,signal);
    const target=new URL(plan.url,this.base);
    if (target.username || target.password || (plan.mode==='direct' ? target.protocol!=='https:' : target.origin!==this.base.origin)) {
      throw new ApiError(502,'invalid_transfer_instruction');
    }
    const response=await checked(await this.fetcher(target,{
      credentials:plan.mode==='direct'?'omit':'same-origin',cache:'no-store',redirect:'error',signal,
      headers:resumption?{range:'bytes='+resumption.offset+'-','if-range':resumption.etag}:{},
    }));
    if (!response.body) throw new ApiError(502,'download_unavailable');
    if (resumption && (response.status!==206 || response.headers.get('etag')!==resumption.etag)) {
      await response.body.cancel();
      throw new ApiError(409,'object_version_conflict');
    }
    await response.body.pipeTo(writer,{signal});
  }
}
