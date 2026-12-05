import { createApp,h } from 'vue';
import { IndexedDbTransfers,TransferClient } from '@aryuki/transfer-client';
import { StorageUploader } from '@aryuki/storage-vue';
import '@aryuki/storage-vue/style.css';

// Mount only after the host App has established its same-origin BFF session.
export async function mountStorage(element,accountNamespace) {
  const transfer=new TransferClient(location.origin,{
    persistence:typeof indexedDB==='undefined' ? undefined : new IndexedDbTransfers(accountNamespace),
  });
  await transfer.restore();
  const app=createApp({render:()=>h(StorageUploader,{controller:transfer})});
  app.mount(element);
  void transfer.refreshQuota().catch(()=>{});
  return {transfer,unmount:()=>app.unmount()};
}
