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
  npm run check --prefix scripts/sdk      every operation is covered, and no
                                          released name is lost
  npm test --prefix scripts/sdk           the check catches what it must
  npm run generate --prefix scripts/sdk -- python <fish-audio-python checkout>
  npm run generate --prefix scripts/sdk -- typescript <fish-audio-typescript checkout>
  npm run generate --prefix scripts/sdk -- go <fish-audio-go checkout>

The API has a new operation: the check names it. Give it a name in overlay.yaml
and a row in sdk.yaml, then generate the three SDKs. A name is public once released.

A released name stays, marked deprecated, until the next major version of the
SDKs, as long as the API accepts it. The API leaves a field it deprecates out of
openapi.json, so a schema sync can take a released name away. The check, and
generate, compare what they would write with the last release of each SDK, and
list every name that is gone or changed:
  a field            put it back in overlay.yaml with deprecated: true, a $ref to
                     the field that replaced it, and a description that ends in a
                     paragraph "Deprecated: use `...`."
  a type             x-former-names: [Old] on the schema that has its fields now
  a value            x-former-values: [value] on the enum
  a method that      query_added: true in its row of sdk.yaml: Go keeps the
  gained a query     method and adds one WithParams, TypeScript takes both forms
  a response field   the SDKs have to follow: an entry under breaks in sdk.yaml.
  that can now be    Name it in the release notes
  null or missing
  a field the API    keep it, and say so in its description. To remove it, or
  refuses now        anything else on purpose: an entry under breaks
An entry under breaks allows one change of one name, in the next major version
only. A type that goes and each field that had it are entries of their own.
Delete an entry once it is released: the check refuses one that matches no change.

The check needs GitHub, Go and Python 3: it reads the release tags on the main
branch of each SDK, with the parser of its language (released.mjs,
released-names.go, released-names.py; typescript is here for its parser).
Its limit: it sees no loss when a release is wrong itself, with a file left out
of generated.sha256 or its tag on an old commit of main.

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

One operation can be several methods (sdk.yaml `methods`): each method has a
fixed set of the body's fields and states which of them it requires. A
knowledge source is created from a file with create, as in the released SDKs,
or from a web page with create_from_url (createFromUrl, CreateFromURL); both
post to the same endpoint, and neither takes the other's fields. The check
refuses a method without a required field of its own, a field in no method, a
field the API requires that a method leaves optional, and a method outside the
operation's namespace or named as another operation.

What is generated: one thin method per operation, the types (WebhookPayload is
any webhook, told apart by `event`; not with --only), and
tests/fixtures/agents.json (testdata/agents.json in Go), which is the same file in
the three SDKs. Requests,
retries, errors and pages are hand-written in each SDK, and so is
agents.tests.batches.wait (CUSTOM in typescript.mjs, BASE in python.mjs). generated.sha256 in the
SDK lists the generated files; the generator does not overwrite one that was
edited by hand, and `shasum -a 256 -c generated.sha256` finds it.

contract.mjs reads the three files into a model with nothing language-specific;
typescript.mjs, python.mjs and go.mjs write it out. Python is laid out by the
ruff of the Python checkout, Go by gofmt. Go's generated names are checked
against the names the Go checkout already declares, and --only keeps the
webhook types for Go. In the Go checkout every generated file is agents_*.go
and no hand-written one is (its codecov.yml leaves agents_*.go out).
