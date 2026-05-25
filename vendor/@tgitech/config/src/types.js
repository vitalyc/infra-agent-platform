const { ConfigError } = require("./errors");

class Field {
  constructor(kind) {
    this.kind = kind;
    this._optional = false;
    this._default = undefined;
    this._hasDefault = false;
    this._secret = false;
    this._enum = null;
  }

  optional() { this._optional = true; return this; }
  default(v) { this._default = v; this._hasDefault = true; return this; }
  secret() { this._secret = true; return this; }

  enum(values) {
    this._enum = Array.isArray(values) ? values : null;
    return this;
  }

  parse(name, raw, options) {
    if (raw === undefined || raw === null || raw === "") {
      if (this._hasDefault) return this._default;
      if (this._optional) return undefined;
      throw new ConfigError(`Missing required env var: ${name}`, { name, kind: this.kind });
    }

    let value = raw;
    if (options?.trimStrings && typeof value === "string") value = value.trim();

    switch (this.kind) {
      case "string":
        value = String(value);
        break;
      case "int": {
        const n = Number(value);
        if (!Number.isInteger(n)) throw new ConfigError(`Invalid int for ${name}: "${raw}"`, { name, kind: this.kind, raw });
        value = n;
        break;
      }
      case "float": {
        const n = Number(value);
        if (!Number.isFinite(n)) throw new ConfigError(`Invalid number for ${name}: "${raw}"`, { name, kind: this.kind, raw });
        value = n;
        break;
      }
      case "bool": {
        const s = String(value).toLowerCase();
        if (["1","true","yes","y","on"].includes(s)) value = true;
        else if (["0","false","no","n","off"].includes(s)) value = false;
        else throw new ConfigError(`Invalid boolean for ${name}: "${raw}"`, { name, kind: this.kind, raw });
        break;
      }
      case "json":
        try { value = typeof value === "string" ? JSON.parse(value) : value; }
        catch { throw new ConfigError(`Invalid JSON for ${name}`, { name, kind: this.kind, raw }); }
        break;
      default:
        throw new ConfigError(`Unknown type for ${name}`, { name, kind: this.kind });
    }

    if (this._enum && !this._enum.includes(value)) {
      throw new ConfigError(`Invalid value for ${name}: "${value}". Allowed: ${this._enum.join(", ")}`, { name, kind: this.kind, raw, allowed: this._enum });
    }

    return value;
  }
}

const t = {
  string: () => new Field("string"),
  int: () => new Field("int"),
  float: () => new Field("float"),
  bool: () => new Field("bool"),
  json: () => new Field("json"),
  enum: (values) => new Field("string").enum(values),
};

module.exports = { t, Field };
