<script setup lang="ts">
import { onMounted, ref } from 'vue';

type Grant = { user_uuid:string; scope:string; revoked_at:number|null };
const grants=ref<Grant[]>();
const subject=ref('');
const scope=ref('catalog:write');
const enabled=ref(true);
const reason=ref('');
const message=ref('');
const busy=ref(false);

async function load() {
  try {
    const response=await fetch('/v1/admin/access',{signal:AbortSignal.timeout(7000)});
    if (!response.ok) throw new Error();
    const result=await response.json();
    grants.value=result.items;
  } catch { message.value='Could not load administrator grants.'; }
}

async function save() {
  busy.value=true;
  message.value='';
  try {
    const response=await fetch('/v1/admin/access',{method:'PUT',headers:{'content-type':'application/json'},
      body:JSON.stringify({user_uuid:subject.value.trim(),scope:scope.value,enabled:enabled.value,reason:reason.value}),signal:AbortSignal.timeout(7000)});
    if (response.status===204) {
      message.value='Administrator grant updated.';
      reason.value='';
      await load();
    } else if ((await response.json()).code==='recent_login_required') {
      message.value='Sign out of AuthCenter and sign in again before changing administrator access.';
    } else { message.value='The grant was rejected. Check the user ID and reason.'; }
  } catch { message.value='Could not update the administrator grant.'; }
  finally { busy.value=false; }
}
onMounted(load);
</script>

<template>
  <section class="ui-card section-stack" aria-labelledby="access-heading">
    <h2 id="access-heading">Administrator access</h2>
    <p>The platform Owner account is protected. Grant specific Billing permissions using an AuthCenter user ID.</p>
    <dl v-if="grants?.length" class="section-stack">
      <div v-for="grant in grants" :key="grant.user_uuid+':'+grant.scope">
        <dt>{{ grant.user_uuid }}</dt>
        <dd>{{ grant.scope }} · {{ grant.revoked_at===null ? 'Active' : 'Revoked' }}</dd>
      </div>
    </dl>
    <p v-else-if="grants">No additional administrator grants.</p>
    <form class="section-stack" @submit.prevent="save">
      <label>User ID <input v-model="subject" required maxlength="100" autocomplete="off"></label>
      <label>Permission <select v-model="scope"><option value="catalog:write">Catalog management</option><option value="payments:refund">Refund management</option><option value="storage:admin">Storage management</option></select></label>
      <label>Action <select v-model="enabled"><option :value="true">Grant</option><option :value="false">Revoke</option></select></label>
      <label>Audit reason <input v-model="reason" required minlength="3" maxlength="220"></label>
      <button class="ui-button-primary" type="submit" :disabled="busy">Save administrator grant</button>
    </form>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
