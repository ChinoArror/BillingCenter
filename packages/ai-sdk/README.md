# @aryuki-dev/ai-sdk

AI Gateway client for Apps: `generate` and `stream` (server-sent events) against admin-configured model aliases.
Aliases (for example `gemini-a`) are configured in Billing AdminDash and can change their upstream model without an App
release. Use server-side credentials through HTTPS or a Cloudflare Service Binding.

## Install

The packages are private on GitHub Packages under `@aryuki-dev`. Add this to the project `.npmrc` and authenticate with a
read-only Packages token that has access to the `@aryuki-dev` packages (keep the token out of the repository):

```
@aryuki-dev:registry=https://npm.pkg.github.com
```

```sh
npm install @aryuki-dev/ai-sdk@0.1.0-alpha.2 @aryuki-dev/shared-types@0.1.0-alpha.1
```

Prereleases are published with the `alpha` dist-tag. Pin exact versions.

## Generate

```ts
const result = await ai.generate({ model_code: 'gemini-a', input: 'Summarise this note', operation_id: 'gen-' + crypto.randomUUID() },
  { accessToken, serviceToken });
// result.text, result.usage?.total_tokens, result.usage?.billed_units
```

`billed_units` is the provider token count multiplied by the alias usage weight, rounded up. A model that is not
available to the user's App or plan is refused with `model_not_available_for_plan` (403); quota and provider limits
return 429 with a stable `code`.
