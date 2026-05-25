/**
 * Cross-field validation helpers.
 *
 * A rule returns either:
 * - undefined / [] when ok
 * - array of { message, fields } when invalid
 */
function requireTogether(fields) {
  const list = Array.isArray(fields) ? fields.filter(Boolean) : [];
  return (cfg) => {
    const present = list.filter((k) => cfg[k] !== undefined && cfg[k] !== null && cfg[k] !== "");
    if (present.length === 0) return;
    const missing = list.filter((k) => cfg[k] === undefined || cfg[k] === null || cfg[k] === "");
    if (missing.length === 0) return;
    return [{
      message: `Config rule failed: if any of [${list.join(", ")}] is set, all must be set. Missing: ${missing.join(", ")}`,
      fields: list
    }];
  };
}

/**
 * validate: rules.allOf(
 *     rules.requireTogether([
 *       "COGNITO_USER_POOL_ID",
 *       "COGNITO_CLIENT_ID",
 *     ]),
 *     rules.requireTogether([
 *       "ATHENA_DB",
 *       "ATHENA_OUTPUT_LOCATION",
 *       "ATHENA_TABLE_DEVICE_METRICS",
 *     ]),
 *   ),
 */
function allOf(...validators) {
    return (cfg) => {
        const issues = [];
        for (const v of validators) {
            if (typeof v !== "function") continue;
            const res = v(cfg);
            if (Array.isArray(res)) issues.push(...res);
            else if (res) issues.push(res);
        }
        return issues.length ? issues : undefined;
    };
}

module.exports = { requireTogether, allOf };
