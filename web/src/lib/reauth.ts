// "Verify it's you" for changes that need a recent sign-in. Instead of asking the administrator to sign out and back
// in, Aryuki Account's verification opens in a small window (password, passkey or authenticator); when it reports
// success the caller retries the change once. Returns true after a successful verification.
import { askConfirm } from './confirm';
import { accountOrigin } from './session';

let pending: Promise<boolean> | null = null;

export function verifyItsYou(): Promise<boolean> {
  pending ??= (async () => {
    try {
      const ok = await askConfirm('This change needs a recent sign-in. Verify it’s you in Aryuki Account; the change continues afterwards.',
        { title: 'Verify it’s you', confirmLabel: 'Verify it’s you' });
      if (!ok) return false;
      const origin = accountOrigin.value;
      const popup = window.open(`${origin}/dash/verify?continue=close`, 'aryuki-verify', 'popup,width=480,height=640');
      if (!popup) { location.assign(`${origin}/dash/verify?continue=${encodeURIComponent(location.href)}`); return false; }
      return await new Promise<boolean>(resolve => {
        const done = (result: boolean) => { window.removeEventListener('message', onMessage); window.clearInterval(timer); resolve(result); };
        const onMessage = (event: MessageEvent) => {
          if (event.origin === origin && event.data?.type === 'aryuki-admin-verified') done(true);
        };
        window.addEventListener('message', onMessage);
        const timer = window.setInterval(() => { if (popup.closed) done(false); }, 500);
      });
    } finally { pending = null; }
  })();
  return pending;
}
