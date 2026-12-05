import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_FILE_BYTES, MAX_PROXY_REQUEST_BYTES, parseStoragePolicy } from '@aryuki-dev/shared-types';
import { planUpload, S3CompatibleAdapter } from '@aryuki-dev/storage-sdk';
import { TransferClient } from '@aryuki-dev/transfer-client';
import { smallFilePolicy,multipartPolicy } from '../examples/storage-policies.mjs';

test('file policies honor the 3 GiB ceiling, explicit multipart thresholds and the decimal proxy ceiling',()=>{
  const MiB=1024**2;
  assert.ok(parseStoragePolicy(smallFilePolicy));
  assert.deepEqual(planUpload(smallFilePolicy,20*MiB,['proxy'],'direct'),
    {mode:'proxy',multipart:false,partBytes:20*MiB,parts:0});
  assert.throws(()=>planUpload(smallFilePolicy,20*MiB+1,['proxy'],'proxy'),/file_too_large/);
  assert.equal(planUpload(multipartPolicy,32*MiB-1,['proxy'],'proxy').multipart,false);
  assert.equal(planUpload(multipartPolicy,32*MiB,['proxy'],'proxy').parts,2);
  assert.equal(planUpload(multipartPolicy,MAX_FILE_BYTES,['proxy'],'proxy').parts,192);
  assert.throws(()=>planUpload(multipartPolicy,MAX_FILE_BYTES+1,['proxy'],'proxy'),/file_too_large/);
  const noMultipart={...smallFilePolicy,max_file_size_bytes:100*MiB};
  for (const bytes of [100_000_000,100*MiB]) {
    assert.throws(()=>planUpload(noMultipart,bytes,['proxy'],'proxy'),/transfer_mode_unavailable/);
    assert.equal(planUpload(noMultipart,bytes,['direct'],'proxy').mode,'direct');
  }
  assert.equal(planUpload(noMultipart,MAX_PROXY_REQUEST_BYTES,['proxy'],'proxy').mode,'proxy');
  assert.equal(parseStoragePolicy({...noMultipart,allowed_transfer_modes:['proxy']}),null);
  assert.throws(()=>planUpload(smallFilePolicy,0,['proxy'],'proxy'),/file_too_large/);
  assert.equal(planUpload({...smallFilePolicy,allow_empty:true},0,['proxy'],'proxy').partBytes,0);
});

test('S3 direct writes are opt-in and signatures bind the object, length and conditional creation',async ()=>{
  const config={endpoint:'https://s3.example.invalid',bucket:'private-example',bucketRef:'example',
    region:'auto',accessKeyId:'example-access-id',secretAccessKey:'fixture-only'};
  const key='aryuki/example-file';
  const locked=new S3CompatibleAdapter(config);
  assert.deepEqual(locked.modes,[]);
  await assert.rejects(()=>locked.signPut(key,337,300),/direct_transfer_unverified/);
  const adapter=new S3CompatibleAdapter({...config,conditionalPutAndSignedLengthVerified:true});
  const signed=await adapter.signPut(key,337,300);
  const url=new URL(signed.url);
  assert.equal(url.pathname,'/private-example/'+key);
  assert.equal(url.searchParams.get('X-Amz-Expires'),'300');
  assert.match(url.searchParams.get('X-Amz-SignedHeaders'),/content-length/);
  assert.match(url.searchParams.get('X-Amz-SignedHeaders'),/if-none-match/);
  assert.deepEqual(signed.headers,{'if-none-match':'*'});
  const part=new URL((await adapter.signPart(key,'opaque-upload',2,337,300)).url);
  assert.equal(part.searchParams.get('uploadId'),'opaque-upload');
  assert.equal(part.searchParams.get('partNumber'),'2');
});

test('Transfer client resumes from trusted parts, avoids duplicate uploads and streams the expected Range',async ()=>{
  const sessionId='6c27a13c-8d85-4616-affc-c1eabc164c24';
  const fileId='ea9a525d-3f99-434e-8e8c-8aaca1731f27';
  const files=new Map();
  const events=[];
  const fixture=new TransferClient('https://app.example.invalid',{
    persistence:{list:async()=>Array.from(files.values()),put:async item=>files.set(item.id,{...item}),delete:async id=>files.delete(id)},
    async fetch(url,init) {
      const path=new URL(url).pathname;
      switch (path) {
        case '/v1/storage/uploads':
          assert.ok(init.headers['idempotency-key']);
          return Response.json({session_id:sessionId, state:'uploading',upload_type:'multipart',
            transfer_mode:'proxy',part_size_bytes:4,total_parts:2,concurrency:2});
        case '/v1/storage/uploads/'+sessionId+'/parts':
          return Response.json({items:[{part_number:1,size_bytes:4,etag:'trusted'}]});
        case '/v1/storage/uploads/'+sessionId+'/complete':
          return Response.json({object_id:fileId});
        case '/v1/storage/files/'+fileId+'/download':
          return Response.json({mode:'proxy',url:'/v1/storage/files/'+fileId+'/content'});
        default:
          assert.equal(init.headers.range,'bytes=4-');
          return new Response('tail',{status:206,headers:{etag:'"fixture-etag"'}});
      }
    },
    async put(url,blob,_headers,_signal,onProgress) {
      events.push([url.pathname,await blob.text()]);
      onProgress(blob.size);
    },
  });
  const finish=new Promise(resolve=>fixture.subscribe(()=>{ if (fixture.getItems()[0]?.state==='ready') resolve(); }));
  await fixture.enqueue([new File(['headtail'],'local.bin',{lastModified:1000})]);
  await finish;
  assert.deepEqual(events,[['/v1/storage/uploads/'+sessionId+'/parts/2','tail']]);
  assert.equal(files.size,0);
  const data=[];
  await fixture.download(fileId,new WritableStream({write:chunk=>data.push(chunk)}),{offset:4,etag:'"fixture-etag"'});
  assert.equal(Buffer.concat(data).toString(),'tail');
});
