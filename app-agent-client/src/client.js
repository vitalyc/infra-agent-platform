const fs = require("fs");
const { postJson } = require("./http");

function normalizeBaseUrl(baseUrl) {
  const trimmed = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "http://127.0.0.1:42873";
  return trimmed;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitterMs(ms, jitterFraction = 0.1) {
  const delta = Math.floor(ms * jitterFraction);
  if (delta <= 0) return ms;
  return ms + (Math.floor(Math.random() * (2 * delta + 1)) - delta);
}

function computeNextHeartbeatMs(response, defaultHeartbeatMs) {
  const seconds = response && response.next_heartbeat_in_seconds;
  if (typeof seconds === "number" && seconds > 0) return Math.floor(seconds * 1000);
  return defaultHeartbeatMs;
}

async function safeUnregisterOnce({ baseUrl, token, instanceDescriptor, requestTimeoutMs, logger }) {
  try {
    const url = `${normalizeBaseUrl(baseUrl)}/v1/app/unregister`;
    const payload = {
      service_type: instanceDescriptor.serviceType,
      instance_key: instanceDescriptor.instanceKey,
      pid: instanceDescriptor.pid,
      reason: instanceDescriptor.reason || "app_shutdown",
    };
    await postJson(url, token, payload, requestTimeoutMs);
  } catch (e) {
    if (logger && typeof logger.debug === "function") {
      logger.debug({ err: String(e && e.message ? e.message : e) }, "agent-service unregister best-effort failed");
    }
  }
}

class AgentClient {
  constructor(opts) {
    const options = opts || {};

    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.token = options.token;
    if (!this.token && options.tokenFile) {
      // Read token once at startup. The token file should be protected by OS permissions.
      this.token = fs.readFileSync(options.tokenFile, "utf8").trim();
    }
    if (!this.token && process && process.env && process.env.AGENT_LOCAL_TOKEN) {
      this.token = process.env.AGENT_LOCAL_TOKEN;
    }
    if (!this.token && process && process.env && process.env.AGENT_LOCAL_TOKEN_FILE) {
      this.token = fs.readFileSync(process.env.AGENT_LOCAL_TOKEN_FILE, "utf8").trim();
    }

    // identity (application-defined)
    this.serviceType = options.serviceType;
    this.instanceKey = options.instanceKey;

    this.instanceDescriptor = {
      displayName: options.displayName,
      pid: options.pid,
      version: options.version,
      startedAt: options.startedAt,
      installRoot: options.installRoot,
      configRoots: options.configRoots,
      configFiles: options.configFiles,
      logTargets: options.logTargets,
      tags: options.tags,
      health: options.health,
      counters: options.counters,
      meta: options.meta,
    };

    this.requestTimeoutMs = options.requestTimeoutMs || 1500;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs || 30000;

    // backoff for registration/heartbeat failures
    this.retryBaseMs = options.retryBaseMs || 1000;
    this.retryMaxMs = options.retryMaxMs || 30000;
    this.heartbeatTimer = null;
    this.registrationInFlight = false;
    this.stopped = false;
    this.retryAttempts = 0;

    this.logger = options.logger;

    // hooks
    this.onRegistered = options.onRegistered;
    this.onHeartbeat = options.onHeartbeat;
    this.onError = options.onError;
  }

  _requireFields() {
    if (!this.token) throw new Error("app-agent-client: token is required");
    if (!this.serviceType) throw new Error("app-agent-client: serviceType is required");
    if (!this.instanceKey) throw new Error("app-agent-client: instanceKey is required");
  }

  _makeRegisterPayload() {
    const d = this.instanceDescriptor;
    return {
      service_type: this.serviceType,
      instance_key: this.instanceKey,
      display_name: d.displayName,
      pid: d.pid,
      version: d.version,
      started_at: d.startedAt,
      install_root: d.installRoot,
      config_roots: Array.isArray(d.configRoots) ? d.configRoots : undefined,
      config_files: Array.isArray(d.configFiles) ? d.configFiles : undefined,
      log_targets: Array.isArray(d.logTargets) ? d.logTargets : undefined,
      tags: d.tags && typeof d.tags === "object" ? d.tags : undefined,
      health: d.health,
      counters: d.counters,
      meta: d.meta,
    };
  }

  _makeHeartbeatPayload(partial) {
    const p = partial || {};
    const d = this.instanceDescriptor;
    return {
      service_type: this.serviceType,
      instance_key: this.instanceKey,
      pid: d.pid,
      version: p.version || d.version,
      status: p.status || "ok",
      tags: p.tags && typeof p.tags === "object" ? p.tags : d.tags,
      counters: p.counters || d.counters,
    };
  }

  _nextRetryMs() {
    this.retryAttempts += 1;
    const exp = Math.min(this.retryMaxMs, this.retryBaseMs * Math.pow(2, this.retryAttempts - 1));
    return exp;
  }

  _resetRetry() {
    this.retryAttempts = 0;
  }

  async registerOnce() {
    this._requireFields();
    const url = `${this.baseUrl}/v1/app/register`;
    const payload = this._makeRegisterPayload();
    return postJson(url, this.token, payload, this.requestTimeoutMs);
  }

  async heartbeatOnce(partial) {
    this._requireFields();
    const url = `${this.baseUrl}/v1/app/heartbeat`;
    const payload = this._makeHeartbeatPayload(partial);
    return postJson(url, this.token, payload, this.requestTimeoutMs);
  }

  async stop() {
    this.stopped = true;
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    await safeUnregisterOnce({
      baseUrl: this.baseUrl,
      token: this.token,
      instanceDescriptor: {
        serviceType: this.serviceType,
        instanceKey: this.instanceKey,
        pid: this.instanceDescriptor.pid,
        reason: "app_shutdown",
      },
      requestTimeoutMs: this.requestTimeoutMs,
      logger: this.logger,
    });
  }

  async startRegistration() {
    this._requireFields();
    if (this.registrationInFlight) return;
    this.registrationInFlight = true;

    const run = async () => {
      while (!this.stopped) {
        try {
          const resp = await this.registerOnce();
          this._resetRetry();
          if (this.logger && typeof this.logger.log === "function") {
            this.logger.log(`app-agent-client registered: service=${this.serviceType} instance=${this.instanceKey} pid=${this.instanceDescriptor.pid}`);
          }
          if (this.onRegistered) {
            try {
              this.onRegistered(resp);
            } catch {}
          }
          // schedule first heartbeat right away or based on agent hint
          const nextMs = computeNextHeartbeatMs(resp, this.heartbeatIntervalMs);
          this._scheduleHeartbeatLoop(nextMs);
          return;
        } catch (e) {
          const statusCode = e && e.statusCode;
          // Token/config errors are not transient.
          if (statusCode === 401 || statusCode === 400) {
            if (this.onError) this.onError(e);
            throw e;
          }

          const waitMs = jitterMs(this._nextRetryMs(), 0.2);
          if (this.logger && typeof this.logger.warn === "function") {
            this.logger.warn({ err: e && e.message ? e.message : String(e), waitMs }, "agent-service register failed; retrying");
          }
          await sleep(waitMs);
        }
      }
    };

    try {
      await run();
    } finally {
      this.registrationInFlight = false;
    }
  }

  _scheduleHeartbeatLoop(ms) {
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    const delayMs = Math.max(500, ms);
    this.heartbeatTimer = setTimeout(() => this._heartbeatTick(), delayMs);
  }

  async _heartbeatTick() {
    if (this.stopped) return;

    try {
      const resp = await this.heartbeatOnce();
      this._resetRetry();
      if (this.onHeartbeat) {
        try {
          this.onHeartbeat(resp);
        } catch {}
      }
      const nextMs = computeNextHeartbeatMs(resp, this.heartbeatIntervalMs);
      this._scheduleHeartbeatLoop(nextMs);
      return;
    } catch (e) {
      const statusCode = e && e.statusCode;

      // unknown instance -> must re-register and continue
      if (statusCode === 409) {
        try {
          const regResp = await this.registerOnce();
          const nextMs = computeNextHeartbeatMs(regResp, this.heartbeatIntervalMs);
          this._scheduleHeartbeatLoop(nextMs);
          return;
        } catch (e2) {
          if (this.onError) this.onError(e2);
          // fall-through to backoff schedule
        }
      }

      // token/config errors are not transient
      if (statusCode === 401 || statusCode === 400) {
        if (this.onError) this.onError(e);
        throw e;
      }

      const waitMs = jitterMs(this._nextRetryMs(), 0.2);
      if (this.logger && typeof this.logger.warn === "function") {
        this.logger.warn({ err: e && e.message ? e.message : String(e), waitMs }, "agent-service heartbeat failed; retrying");
      }
      this._scheduleHeartbeatLoop(waitMs);
    }
  }
}

function createAgentClient(config) {
  if (!config || typeof config !== "object") throw new Error("createAgentClient requires a config object");

  return new AgentClient(config);
}

module.exports = { createAgentClient };

