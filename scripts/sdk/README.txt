The Agent part of the Python and TypeScript SDKs is generated from here.

  api-reference/openapi.json   the API, synced from production; never edited
  api-reference/overlay.yaml   what the SDKs need and the spec does not say: a
                               name for each operation and response, the
                               webhook payloads, and x-sensitive on a response
                               field that holds a credential (OpenAPI Overlay 1.2)
  api-reference/sdk.yaml       how each operation is called: retries, the list's
                               items, a longer timeout

None of it is a page of the docs: .mintignore keeps these files out of the site.

  npm ci --prefix scripts/sdk
  npm run check --prefix scripts/sdk      every operation is covered
  npm test --prefix scripts/sdk           the check catches what it must
  npm run generate --prefix scripts/sdk -- python <fish-audio-python checkout>
  npm run generate --prefix scripts/sdk -- typescript <fish-audio-typescript checkout>

The API has a new operation: the check names it. Give it a name in overlay.yaml
and a row in sdk.yaml, then generate both SDKs. A name is public once released.

x-sensitive (a signed URL, a token, a secret): the SDKs keep the value for the
caller and mask it in the object's text form. Python declares the field with
repr=False and APIModel shows it masked in repr and str; TypeScript gets the
field's paths in the response (`sensitive` on the operation) and hides them
from util.inspect (console.log). A logger that reads the fields or the JSON
itself still sees the value. The check refuses a mark the SDKs cannot honour:
inside a field, beside a list's items, in a type that holds itself, or
anywhere it ends up in no operation's response (a whole response, a paging
field, an alias a field does not reach).

What is generated: one thin method per operation, the types (WebhookPayload is
any webhook, told apart by `event`; not with --only), and
tests/fixtures/agents.json, which is the same file in both SDKs. Requests,
retries, errors and pages are hand-written in each SDK, and so is
agents.tests.batches.wait (CUSTOM in typescript.mjs, BASE in python.mjs). generated.sha256 in the
SDK lists the generated files; the generator does not overwrite one that was
edited by hand, and `shasum -a 256 -c generated.sha256` finds it.

contract.mjs reads the three files into a model with nothing language-specific;
typescript.mjs and python.mjs write it out. Python is laid out by the ruff of
the Python checkout.
