const { ConfigError } = require("./errors");

module.exports = function loadConfig(env, schema, options = {}) {
  const out = {};
  const secrets = new Set();
  const errors = [];
  const trace = [];
  const sources = options.sources || {};

  for (const [name, field] of Object.entries(schema)) {
    let value;
    let defaultUsed = false;

    try {
      const raw = env[name];
      const isMissingRaw = raw === undefined || raw === null || raw === "";
      if (isMissingRaw && field._hasDefault) defaultUsed = true;

      value = field.parse(name, raw, options);
      out[name] = value;
      if (field._secret) secrets.add(name);

      if (options.trace) {
        let source = "env";
        if (defaultUsed) source = "default";
        else if (sources[name]) source = sources[name];

        trace.push({
          name,
          value: field._secret ? "***" : value,
          source,
          required: !field._optional && !field._hasDefault,
          optional: field._optional,
          defaultUsed,
        });
      }
    } catch (e) {
      errors.push(e);
    }
  }

  if (typeof options.validate === "function") {
    try {
      const res = options.validate(out);
      const issues = Array.isArray(res) ? res : (res ? [res] : []);
      for (const it of issues) {
        if (!it) continue;
        const msg = it.message || "Config cross-field validation failed";
        errors.push(new ConfigError(msg, { fields: it.fields }));
      }
    } catch (e) {
      errors.push(e instanceof ConfigError ? e : new ConfigError(String(e.message || e), {}));
    }
  }

  if (errors.length) {
    throw new ConfigError(
      "Configuration validation failed:\n" + errors.map(e => `- ${e.message}`).join("\n"),
      { errors }
    );
  }

  Object.defineProperty(out, "safe", {
    enumerable: false,
    value() {
      const copy = {};
      for (const [k, v] of Object.entries(out)) {
        copy[k] = secrets.has(k) ? "***" : v;
      }
      return copy;
    }
  });

  Object.defineProperty(out, "trace", {
    enumerable: false,
    value() {
      if (!options.trace) return [];
      return trace.slice();
    }
  });

  return out;
};
