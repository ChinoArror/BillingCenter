# @aryuki-dev/transfer-client

Browser client for protocol version 1 on the SubApp origin. Use `TransferClient` after establishing the App BFF session. The client implements the optional Vue uploader controller or can drive a custom interface.

Pass `new IndexedDbTransfers(appAndAccountNamespace)` to preserve upload metadata across page reloads. Persisted fields contain no file contents, credential or pre-signed URL. Call `restore()`, then reselect the original file if needed. A sampled fingerprint catches accidental selection of another file. A provider-verified checksum policy is separate.

Multipart queries the App for trusted completed parts, obtains batched signatures when using direct mode, retries failed requests and uploads remaining parts with the permitted concurrency. Single PUT retries the full blob. `download` streams to a caller-supplied `WritableStream`. Supply a trusted ETag and offset when appending a partial download. The App should provide an ordinary download link if the user browser cannot open a streaming file sink.

Browser dependencies: File, Blob, Web Crypto, XMLHttpRequest upload progress and Web Streams. IndexedDB is optional. Initialize only in a client context. This package has no Vue dependency. A workspace pairing example is `examples/storage-vue.mjs`.

Use the BillingCenter build, test, pack and install scripts to validate the local archive and matching shared types. Registry installs use the private `@aryuki-dev` scope on GitHub Packages. Each subsequent release requires owner approval.
