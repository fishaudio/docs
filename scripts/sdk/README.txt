The Agent part of the Python, TypeScript and Go SDKs is generated from here.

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
  npm run generate --prefix scripts/sdk -- go <fish-audio-go checkout>

The API has a new operation: the check names it. Give it a name in overlay.yaml
and a row in sdk.yaml, then generate the three SDKs. A name is public once released.

x-sensitive (a signed URL, a token, a secret, or a map of header values): the
SDKs keep the value for the caller and mask it in the object's text form; in
a map, each value is masked and the names stay readable. Python declares the
field with repr=False and APIModel shows it masked in repr and str; TypeScript
gets the field's paths in the response (`sensitive` on the operation) and
hides them from util.inspect (console.log); Go tags the field
fishaudio:"sensitive", and the Format method of each struct (formatObject in
the SDK) prints it as [redacted] with %v, %+v, %#v and %s, and never prints
RawJSON. A logger that reads the fields or the JSON itself still sees the
value.

The check refuses a mark the SDKs cannot honour: inside a field, beside a
list's items, in a type that holds itself, or anywhere it ends up in no
operation's response (a whole response, a paging field, an alias a field does
not reach, a type only requests use). It also refuses a response field whose
name looks like a credential or headers (the backend's own pattern for
credential header names, plus "header") and that says nothing: mark it
x-sensitive: true, or x-sensitive: false when it is not secret.

x-go-zero-is-absent: true, on a file field that was required and became
optional (the knowledge source file, once the API also took a url). Without it
Go would turn the field from File into Opt[File] and break code written for the
released SDK. With it the field stays a plain File tagged omitzero, and the
hand-written form writer of the Go SDK (eachField) leaves a zero File out. It is
read only on the field's own schema, on an optional file, in a
multipart/form-data body of one variant; any other place, or any value but
true, fails the check. Python and TypeScript are not changed by it.

x-ts-overload: true, on the optional fields of that same form that came with
the other way to call it (url and refresh_frequency). TypeScript keeps the
released request type, the file required and without these fields, and adds a
second type with them (KnowledgeSourcesCreateFromUrlParams, the first of them
required) and an overload of its own, so the two cannot be mixed and code
written for the released type still compiles. Read only where the form's file
has x-go-zero-is-absent; anywhere else the check fails. Python and Go are not
changed by it.

What is generated: one thin method per operation, the types (WebhookPayload is
any webhook, told apart by `event`; not with --only), and
tests/fixtures/agents.json (testdata/agents.json in Go), which is the same file in
the three SDKs. Requests,
retries, errors and pages are hand-written in each SDK, and so is
agents.tests.batches.wait (CUSTOM in typescript.mjs, BASE in python.mjs). generated.sha256 in the
SDK lists the generated files; the generator does not overwrite one that was
edited by hand, and `shasum -a 256 -c generated.sha256` finds it.

contract.mjs reads the three files into a model with nothing language-specific
(but goZeroIsAbsent and tsOverload, above);
typescript.mjs, python.mjs and go.mjs write it out. Python is laid out by the
ruff of the Python checkout, Go by gofmt. Go's generated names are checked
against the names the Go checkout already declares, and --only keeps the
webhook types for Go. In the Go checkout every generated file is agents_*.go
and no hand-written one is (its codecov.yml leaves agents_*.go out).
