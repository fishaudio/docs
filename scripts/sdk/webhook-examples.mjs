// The docs' JSON examples against the webhook payloads in overlay.yaml: every
// field an example shows must be in the contract with that type. Only the
// phone_call.dial_finished example shows `session` in full (the page says so),
// so the others may leave session fields out.

export function checkWebhookExamples(page, model, problems) {
  const types = new Map(model.types.map(t => [t.name, t]));

  for (const { event, payload } of model.webhooks) {
    const fence = new RegExp(
      "```json " + event.replace(".", "\\.") + "\\n(.*?)```",
      "s"
    );
    const example = page.match(fence)?.[1];
    if (!example) {
      problems.push(`${event}: no example in webhooks.mdx`);
      continue;
    }
    const reason = mismatch(JSON.parse(example), payload, event);
    if (reason) problems.push(`webhooks.mdx ${reason}`);
  }

  function mismatch(value, type, path) {
    switch (type.kind) {
      case "any":
        return null;
      case "null":
        return value === null ? null : `${path}: not null`;
      case "integer":
        return Number.isInteger(value) ? null : `${path}: not an integer`;
      case "enum":
        return type.values.includes(value)
          ? null
          : `${path}: unknown value ${value}`;
      case "array":
        if (!Array.isArray(value)) return `${path}: not an array`;
        return first(
          value.map((v, i) => mismatch(v, type.items, `${path}[${i}]`))
        );
      case "map":
        if (typeof value !== "object" || !value)
          return `${path}: not an object`;
        return first(
          Object.entries(value).map(([k, v]) =>
            mismatch(v, type.values, `${path}.${k}`)
          )
        );
      case "union": {
        const reasons = type.of.map(t => mismatch(value, t, path));
        // The last reason that looked inside the value says the most.
        return reasons.includes(null)
          ? null
          : reasons.sort((a, b) => a.length - b.length).at(-1);
      }
      case "ref": {
        if (typeof value !== "object" || !value)
          return `${path}: not an object`;
        const { fields } = types.get(type.name);
        const shortened =
          type.name === "WebhookSession" && !path.startsWith("phone_call.");
        return first([
          ...Object.keys(value)
            .filter(k => !fields.some(f => f.name === k))
            .map(k => `${path}.${k}: not in overlay.yaml (${type.name})`),
          ...fields.map(f =>
            f.name in value
              ? mismatch(value[f.name], f.type, `${path}.${f.name}`)
              : f.required && !shortened
                ? `${path}.${f.name}: required in overlay.yaml, not in the example`
                : null
          ),
        ]);
      }
      default:
        return typeof value === type.kind
          ? null
          : `${path}: not a ${type.kind}`;
    }
  }
}

const first = reasons => reasons.find(Boolean) ?? null;
