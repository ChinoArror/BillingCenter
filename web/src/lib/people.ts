import { reactive } from 'vue';
import type { EntityOption } from '../components/ui/EntityPicker.vue';

// Resolves AuthCenter user IDs to readable names for administrator tables, through the authorized directory.
export type Person = { uuid: string; display_name: string; username: string; email: string | null; status: string; created_at?: string | null };
export const people = reactive(new Map<string, Person | null>());

export function personOption(person: Person): EntityOption {
  return { id: person.uuid, label: person.display_name || person.username, sub: [person.email, '@' + person.username].filter(Boolean).join(' · '),
    meta: person.status !== 'active' ? person.status : undefined };
}

let pending = new Set<string>();
let timer = 0;
export function resolvePeople(ids: Array<string | null | undefined>) {
  for (const id of ids) if (id && id !== 'admin' && !people.has(id)) pending.add(id);
  window.clearTimeout(timer);
  timer = window.setTimeout(async () => {
    const batch = [...pending].slice(0, 50);
    pending = new Set([...pending].slice(50));
    if (!batch.length) return;
    for (const id of batch) people.set(id, null);
    try {
      const response = await fetch('/v1/admin/directory?ids=' + batch.map(encodeURIComponent).join(','), { credentials: 'same-origin' });
      if (!response.ok) return;
      for (const person of (await response.json()).items as Person[]) people.set(person.uuid, person);
    } catch { /* names stay as IDs */ }
    if (pending.size) resolvePeople([]);
  }, 60);
}

export function personName(id: string | null | undefined) {
  if (!id) return '—';
  if (id === 'admin') return 'Platform Owner';
  const person = people.get(id);
  return person ? person.display_name || person.username : id;
}
export function personSub(id: string | null | undefined) {
  if (!id || id === 'admin') return '';
  const person = people.get(id);
  return person?.email ?? (person === undefined ? '' : id);
}
