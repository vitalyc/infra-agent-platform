# @tgitech/config

Environment configuration loader and validator for TGITech backend services.

This package provides a **clear, explicit, and fail-fast** way to:
- load environment variables (from OS and optional `.env` files)
- validate configuration on service startup
- prevent runtime failures caused by missing or invalid env vars
- safely log configuration without leaking secrets

This package is **CommonJS**, **Node.js ≥ 18**, and designed for **Windows EC2 + Linux**.

---

## Design principles (IMPORTANT)

1. **Fail fast at startup**
   - Missing or invalid config must crash the service immediately
   - No runtime surprises

2. **Explicit behavior**
   - `.env` loading is never implicit
   - Services must explicitly call dotenv loader

3. **Mixed environments are supported**
   - Some services use `.env`
   - Some services rely only on OS environment variables
   - Both are valid and supported

4. **Validation is mandatory**
   - `.env` is only a source
   - Validation decides correctness

---

## Installation

```bash
npm install @tgitech/config
````

---

## Basic usage (recommended pattern)

### `config.js`

```js
const loadDotenv = require("@tgitech/config/dotenv");
const { loadConfig, t, rules } = require("@tgitech/config");


// Try ENV_FILE first, fallback to ".env"
// If no file exists -> do nothing (OS env is used)
const dotenvInfo = loadDotenv({
    paths: [process.env.ENV_FILE, ".env"]
});


module.exports = loadConfig(process.env, {
    NODE_ENV: t.enum(["development", "production", "test"]).default("production"),
    PORT: t.int().default(3000),
    
    AWS_REGION: t.string().default("us-east-1"),
    
    // Cognito
    COGNITO_USER_POOL_ID: t.string().optional(),
    COGNITO_CLIENT_ID: t.string().optional(),
    COGNITO_CLIENT_SECRET: t.string().optional().secret(),
    
    // Database
    MYSQL_HOST: t.string().optional(),
    MYSQL_USER: t.string().optional(),
    MYSQL_PASSWORD: t.string().optional().secret(),
}, {
    trimStrings: true,
    // Trace where values came from (.env / OS env / default)
    sources: dotenvInfo.sources,
    trace: true,
    
    // Cross-field validation
    validate: rules.requireTogether(["COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID"]),
});

```

### Use config in code

```js
const config = require("./config");

console.log("Config safe:", config.safe());
console.table(config.trace()); // shows source + default usage


app.listen(config.PORT, () => {
  console.log("Server started on port", config.PORT);
});
```

---

## `.env` loading (`@tgitech/config/dotenv`)

### Default behavior

```js
loadDotenv();
```

* Tries to load `.env`
* If file does not exist → **no error**
* OS environment variables remain untouched

---

### Custom file

```js
loadDotenv({ path: ".envProd" });
```

---

### Multiple candidates (recommended)

```js
loadDotenv({
  paths: [process.env.ENV_FILE, ".env", ".envProd", ".envDev"],
});
```

First existing file is used.

---

### Strict mode (only when required)

```js
loadDotenv({
  path: ".env",
  required: true,
});
```

Service will fail if file is missing.

---

### Override precedence

```js
loadDotenv({
  path: ".env",
  override: true,
});
```

* `override: false` (default): OS env wins
* `override: true`: `.env` wins

---

## Schema types

### Available types

```js
t.string()
t.int()
t.float()
t.bool()
t.json()
t.enum([...])
```

---

### Modifiers

```js
.optional()   // value may be missing
.default(v)   // default if missing
.secret()     // masked in config.safe()
```

---

### Examples

```js
PORT: t.int().default(3000)
DEBUG: t.bool().default(false)
FEATURE_FLAGS: t.json().optional()
NODE_ENV: t.enum(["development", "production"])
```

---

## Validation behavior

### Missing required variable

```txt
Configuration validation failed:
- Missing required env var: AWS_REGION
```

### Invalid type

```txt
Configuration validation failed:
- Invalid int for PORT: "abc"
```

### Invalid enum

```txt
Configuration validation failed:
- Invalid value for NODE_ENV: "prod". Allowed: development, production
```

Service **does not start**.

---

## `config.safe()` (logging without secrets)

```js
console.log("Config:", config.safe());
```

Output:

```json
{
  "NODE_ENV": "production",
  "PORT": 3000,
  "MYSQL_PASSWORD": "***"
}
```

Secrets are never leaked.

---

## What this package does NOT do (by design)

* ❌ Does not auto-load `.env`
* ❌ Does not silently ignore invalid values
* ❌ Does not read config during runtime
* ❌ Does not mix loading and validation logic

---

## Recommended team rule

> Every service must explicitly call
> `require("@tgitech/config/dotenv")`
> **before** `loadConfig()`

This rule makes startup behavior predictable and debuggable.

---

## License

UNLICENSED
Internal TGITech usage only
