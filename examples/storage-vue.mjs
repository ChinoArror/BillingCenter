import { createApp,h } from 'vue';
import { IndexedDbTransfers,TransferClient } from '@aryuki-dev/transfer-client';
import { StorageUploader } from '@aryuki-dev/storage-vue';
import '@aryuki-dev/storage-vue/style.css';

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
