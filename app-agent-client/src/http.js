const http = require("http");

function createTimeoutPromise(ms) {
  if (!ms || ms <= 0) return null;
  return new Promise((_, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    // prevent unhandled timer leaks when request finishes first
    // eslint-disable-next-line no-unused-vars
    const done = () => clearTimeout(t);
  });
}

function postJson(url, token, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), "utf8");

    const u = new URL(url);
    const options = {
      method: "POST",
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + (u.search || ""),
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": payload.length,
        Authorization: `Bearer ${token}`,
      },
    };

    const req = http.request(options, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => {
        const statusCode = res.statusCode || 0;
        if (statusCode >= 200 && statusCode < 300) {
          if (!data) return resolve({});
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            // If server returns non-json success payload.
            resolve({ raw: data });
          }
          return;
        }

        // Try to parse json error
        let parsed = null;
        try {
          parsed = data ? JSON.parse(data) : null;
        } catch {
          parsed = { raw: data };
        }

        const err = new Error(`http ${statusCode}`);
        err.statusCode = statusCode;
        err.body = parsed;
        reject(err);
      });
    });

    req.on("error", reject);

    let timeoutTimer = null;
    if (timeoutMs && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        req.destroy(new Error("timeout"));
      }, timeoutMs);
    }

    req.write(payload);
    req.end();

    req.on("close", () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    });
  });
}

module.exports = { postJson };

