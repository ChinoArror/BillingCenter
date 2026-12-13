// Capability manifest of the sample App: scopes, a custom action, tool-to-scope mappings and annotations.
// AuthCenter validates it on submission; an administrator approves each revision before it takes effect.
const t = (title, description, ja = title, dja = description) => ({ en: { title, description }, ja: { title: ja, description: dja } });

export function manifest(appId, resource) {
  const s = (cap, action) => `${appId}:${cap}:${action}`;
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const rw = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  return {
    manifest_version: 1, app_id: appId, resource,
    billing_tools: ['status', 'usage_history'],
    // Reserved platform permissions (Account information); each needs its own consent and is never preselected.
    identity_tools: ['profile', 'email'],
    actions: [{ name: 'publish', classification: 'external-effect', risk: 'high',
      text: { en: { verb: 'Publish', description: 'Make test items visible to anyone with the link.' }, ja: { verb: '公開', description: 'テスト項目をリンクを知っている人に公開します。' } } }],
    scopes: [
      { name: s('items', 'read'), major: 1, data_class: 'private', initial: true,
        text: t('View your test items', 'Read and search your Sample Notes test items.', 'テスト項目を表示', 'Sample Notes のテスト項目を読み取り、検索します。') },
      { name: s('items', 'create'), major: 1, data_class: 'private', downstream: ['meter:report'],
        text: t('Create test items', 'Add new test items (counts on the App meter when configured).', 'テスト項目を作成', '新しいテスト項目を追加します。') },
      { name: s('items', 'update'), major: 1, data_class: 'private', implies: [s('items', 'read')],
        text: t('Change your test items', 'Edit the title, text and status of your test items.', 'テスト項目を変更', 'テスト項目のタイトル、本文、状態を編集します。') },
      { name: s('items', 'delete'), major: 1, data_class: 'private', requires_aal: 'aal2',
        text: t('Delete your test items', 'Permanently delete your test items.', 'テスト項目を削除', 'テスト項目を完全に削除します。') },
      { name: s('items', 'publish'), major: 1, data_class: 'private',
        text: t('Publish your test items', 'Make selected test items visible to anyone with the link.', 'テスト項目を公開', '選んだテスト項目をリンクで公開します。') },
    ],
    tools: [
      { name: 'whoami', title: 'Who am I', required_scopes: { all: [s('items', 'read')] }, annotations: ro },
      { name: 'list_permissions', title: 'Granted permissions', required_scopes: { all: [s('items', 'read')] }, annotations: ro },
      { name: 'search_items', title: 'Search test items', required_scopes: { all: [s('items', 'read')] }, annotations: ro },
      { name: 'get_item', title: 'Read a test item', required_scopes: { all: [s('items', 'read')] }, annotations: ro },
      { name: 'create_item', title: 'Create a test item', required_scopes: { all: [s('items', 'create')] }, annotations: rw, downstream: ['meter:report'] },
      { name: 'update_item', title: 'Update a test item', required_scopes: { all: [s('items', 'update')] }, annotations: { ...rw, idempotentHint: true } },
      { name: 'delete_item', title: 'Delete a test item', required_scopes: { all: [s('items', 'delete')] }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, status_check: 'sync' },
      { name: 'publish_item', title: 'Publish a test item', required_scopes: { all: [s('items', 'publish')] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }, status_check: 'cached' },
      { name: 'get_profile', title: 'Your profile', required_scopes: { all: [s('profile', 'read')] }, annotations: ro },
      { name: 'get_email', title: 'Your email address', required_scopes: { all: [s('email', 'read')] }, annotations: ro },
      { name: 'billing_status', title: 'Billing status for this App', required_scopes: { all: [s('billing', 'read')] }, annotations: ro },
      { name: 'billing_allowance', title: 'AI allowance for this App', required_scopes: { all: [s('billing', 'read')] }, annotations: ro },
      { name: 'billing_meters', title: 'Usage meters for this App', required_scopes: { all: [s('billing', 'read')] }, annotations: ro },
      { name: 'billing_storage', title: 'Storage for this App', required_scopes: { all: [s('billing', 'read')] }, annotations: ro },
      { name: 'billing_usage_history', title: 'Usage history for this App', required_scopes: { all: [s('billing_history', 'read')] }, annotations: ro },
    ],
  };
}
