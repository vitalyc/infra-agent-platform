const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const commandsPlatform = require("./commandsPlatform");
const agentTags = require("./agentTags");
const { collectInjectoHostFacts } = require("./injectoCollector");

const execFileAsync = promisify(execFile);
const AGENT_VERSION = require("../package.json").version;
const CLK_TCK = 100;

let lastSystemCpuSample = null;
const lastProcessCpuSamples = new Map();
let linuxBootTimeMsCache = null;

function requestText(method, urlString, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const req = http.request(
      {
        method,
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers: headers || {},
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          const statusCode = res.statusCode || 0;
          if (statusCode >= 200 && statusCode < 300) return resolve(String(data || "").trim());
          reject(new Error(`http ${statusCode}`));
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function fetchEc2InstanceTags(metadataHost, tokenHeaders) {
  try {
    const keysText = await requestText(
      "GET",
      `${metadataHost}/latest/meta-data/tags/instance`,
      tokenHeaders,
      1500,
    );
    const keys = String(keysText || "")
      .split("\n")
      .map((k) => k.trim())
      .filter(Boolean);
    if (!keys.length) return {};
    const entries = await Promise.all(
      keys.map(async (key) => {
        try {
          const value = await requestText(
            "GET",
            `${metadataHost}/latest/meta-data/tags/instance/${encodeURIComponent(key)}`,
            tokenHeaders,
            800,
          );
          return [key, value];
        } catch (_) {
          return null;
        }
      }),
    );
    const tags = {};
    for (const row of entries) {
      if (!row) continue;
      tags[row[0]] = row[1];
    }
    return tags;
  } catch (_) {
    return null;
  }
}

async function fetchEc2Metadata() {
  const metadataHost = "http://169.254.169.254";
  try {
    const token = await requestText(
      "PUT",
      `${metadataHost}/latest/api/token`,
      { "X-aws-ec2-metadata-token-ttl-seconds": "21600" },
      800,
    );
    if (!token) return null;
    const tokenHeaders = { "X-aws-ec2-metadata-token": token };
    const [instanceId, privateIpv4, publicIpv4, region, privateDnsHostname, localHostname, tags] =
      await Promise.all([
        requestText("GET", `${metadataHost}/latest/meta-data/instance-id`, tokenHeaders, 800).catch(() => null),
        requestText("GET", `${metadataHost}/latest/meta-data/local-ipv4`, tokenHeaders, 800).catch(() => null),
        requestText("GET", `${metadataHost}/latest/meta-data/public-ipv4`, tokenHeaders, 800).catch(() => null),
        requestText("GET", `${metadataHost}/latest/meta-data/placement/region`, tokenHeaders, 800).catch(() => null),
        requestText("GET", `${metadataHost}/latest/meta-data/hostname`, tokenHeaders, 800).catch(() => null),
        requestText("GET", `${metadataHost}/latest/meta-data/local-hostname`, tokenHeaders, 800).catch(() => null),
        fetchEc2InstanceTags(metadataHost, tokenHeaders),
      ]);
    if (!instanceId && !privateIpv4 && !publicIpv4 && !region) return null;
    return {
      instance_id: instanceId || null,
      private_ipv4: privateIpv4 || null,
      public_ipv4: publicIpv4 || null,
      region: region || null,
      private_dns_hostname: privateDnsHostname || null,
      local_hostname: localHostname || null,
      tags: tags && typeof tags === "object" ? tags : null,
      tags_available: tags !== null,
    };
  } catch (_) {
    return null;
  }
}

function collectLocalNetworkInterfaces() {
  const interfaces = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (!addr || addr.internal) continue;
      const family = addr.family;
      if (family !== "IPv4" && family !== 4) continue;
      interfaces.push({ interface: name, address: addr.address });
    }
  }
  return {
    interfaces,
    primary_ip: interfaces.length ? interfaces[0].address : null,
  };
}

async function collectNetworkInfo() {
  const local = collectLocalNetworkInterfaces();
  const ec2 = await fetchEc2Metadata();
  return {
    ...local,
    ec2,
  };
}

async function buildHostFacts() {
  const base = commandsPlatform.detectLocalHostCommandsPlatform();
  const network = await collectNetworkInfo();
  const ec2 = network.ec2;
  const config_tags = agentTags.readConfigTags(process.env);
  const displayHostname =
    (ec2 && ec2.tags && ec2.tags.Name) ||
    (ec2 && ec2.local_hostname) ||
    base.hostname;
  const facts = {
    ...base,
    agent_version: AGENT_VERSION,
    display_hostname: displayHostname,
    network,
    config_tags,
  };
  try {
    const injecto = await collectInjectoHostFacts();
    if (injecto) facts.injecto = injecto;
  } catch (_) {
    // best-effort; omit injecto on collector failure
  }
  return facts;
}

function roundPercent(value) {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 10) / 10;
}

function sampleOsCpuTimes() {
  const cpus = os.cpus();
  if (!Array.isArray(cpus) || !cpus.length) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + (t.irq || 0);
  }
  return { idle, total };
}

function computeCpuPercentFromDelta(prev, sample) {
  if (!prev || !sample) return null;
  const deltaTotal = sample.total - prev.total;
  const deltaIdle = sample.idle - prev.idle;
  if (deltaTotal <= 0) return null;
  return roundPercent((1 - deltaIdle / deltaTotal) * 100);
}

function readSystemCpuPercentFromOsCpus() {
  const sample = sampleOsCpuTimes();
  if (!sample) return null;
  const now = Date.now();
  const prev = lastSystemCpuSample;
  lastSystemCpuSample = { ...sample, at: now };
  return computeCpuPercentFromDelta(prev, sample);
}

function parseProcStatCpuLine(line) {
  const parts = String(line || "").trim().split(/\s+/);
  if (parts.length < 5 || parts[0] !== "cpu") return null;
  const nums = parts.slice(1).map((x) => Number(x));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const idle = nums[3] + (nums[4] || 0);
  const total = nums.reduce((sum, n) => sum + n, 0);
  return { idle, total };
}

async function readLinuxSystemCpuPercent() {
  const text = await fs.promises.readFile("/proc/stat", "utf8");
  const line = text.split("\n").find((l) => l.startsWith("cpu "));
  const sample = parseProcStatCpuLine(line);
  if (!sample) return null;

  const now = Date.now();
  const prev = lastSystemCpuSample;
  lastSystemCpuSample = { ...sample, at: now };

  if (!prev) return null;
  const deltaTotal = sample.total - prev.total;
  const deltaIdle = sample.idle - prev.idle;
  if (deltaTotal <= 0) return null;
  return roundPercent((1 - deltaIdle / deltaTotal) * 100);
}

function readWindowsSystemCpuPercent() {
  // Delta via os.cpus() avoids WMI snapshots taken during our own PowerShell probes.
  return readSystemCpuPercentFromOsCpus();
}

async function readLinuxDiskVolumes() {
  const volumes = [];
  const rootStat = await fs.promises.statfs("/");
  volumes.push({
    mount: "/",
    total_bytes: rootStat.blocks * rootStat.bsize,
    free_bytes: rootStat.bavail * rootStat.bsize,
    used_bytes: (rootStat.blocks - rootStat.bfree) * rootStat.bsize,
  });
  return volumes;
}

async function readWindowsDiskVolumes() {
  const script =
    "Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", script], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .map((row) => {
      const total = Number(row.Size || 0);
      const free = Number(row.FreeSpace || 0);
      if (!Number.isFinite(total) || total <= 0) return null;
      return {
        mount: String(row.DeviceID || "").trim() || null,
        total_bytes: total,
        free_bytes: Number.isFinite(free) ? free : null,
        used_bytes: Number.isFinite(free) ? Math.max(0, total - free) : null,
      };
    })
    .filter(Boolean);
}

async function collectSystemMetrics() {
  const collectedAt = new Date().toISOString();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const memory = {
    total_bytes: totalMem,
    free_bytes: freeMem,
    used_bytes: Math.max(0, totalMem - freeMem),
  };

  let cpuPercent = null;
  let disk = [];
  try {
    if (process.platform === "win32") {
      cpuPercent = readWindowsSystemCpuPercent();
      disk = await readWindowsDiskVolumes();
    } else {
      cpuPercent = await readLinuxSystemCpuPercent();
      disk = await readLinuxDiskVolumes();
    }
  } catch (_) {
    // best-effort metrics
  }

  return {
    collected_at: collectedAt,
    cpu_percent: cpuPercent,
    memory,
    disk,
  };
}

async function getLinuxBootTimeMs() {
  if (linuxBootTimeMsCache != null) return linuxBootTimeMsCache;
  const text = await fs.promises.readFile("/proc/stat", "utf8");
  const line = text.split("\n").find((l) => l.startsWith("btime "));
  const btime = line ? Number(line.split(/\s+/)[1]) : NaN;
  if (!Number.isFinite(btime)) throw new Error("linux_btime_unavailable");
  linuxBootTimeMsCache = btime * 1000;
  return linuxBootTimeMsCache;
}

function parseProcPidStat(statText) {
  const closeParen = String(statText).lastIndexOf(")");
  if (closeParen < 0) return null;
  const rest = statText.slice(closeParen + 2).split(" ");
  if (rest.length < 20) return null;
  return {
    utime: Number(rest[11]),
    stime: Number(rest[12]),
    starttime: Number(rest[19]),
  };
}

async function readLinuxProcessMetrics(pid) {
  const [statText, statusText, bootTimeMs] = await Promise.all([
    fs.promises.readFile(`/proc/${pid}/stat`, "utf8"),
    fs.promises.readFile(`/proc/${pid}/status`, "utf8"),
    getLinuxBootTimeMs(),
  ]);
  const stat = parseProcPidStat(statText);
  if (!stat || !Number.isFinite(stat.utime) || !Number.isFinite(stat.stime)) return null;

  const rssMatch = statusText.match(/^VmRSS:\s+(\d+)/m);
  const memoryBytes = rssMatch ? Number(rssMatch[1]) * 1024 : null;

  const startedAtMs = bootTimeMs + (stat.starttime / CLK_TCK) * 1000;
  const startedAt = new Date(startedAtMs).toISOString();
  const uptimeSeconds = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));

  const now = Date.now();
  const cpuTicks = stat.utime + stat.stime;
  const prev = lastProcessCpuSamples.get(pid);
  lastProcessCpuSamples.set(pid, { cpuUnits: cpuTicks, at: now });

  let cpuPercent = null;
  if (prev && Number.isFinite(prev.cpuUnits)) {
    const deltaTicks = cpuTicks - prev.cpuUnits;
    const deltaMs = now - prev.at;
    const cpus = Math.max(1, os.cpus().length);
    if (deltaMs > 0 && deltaTicks >= 0) {
      cpuPercent = roundPercent((deltaTicks / CLK_TCK / (deltaMs / 1000) / cpus) * 100);
    }
  }

  return {
    cpu_percent: cpuPercent,
    memory_bytes: Number.isFinite(memoryBytes) ? memoryBytes : null,
    uptime_seconds: uptimeSeconds,
    started_at: startedAt,
    collected_at: new Date().toISOString(),
  };
}

function parseWmiDateTime(value) {
  const m = String(value || "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString();
}

function parseProcessStartTime(value) {
  const dotNet = String(value || "").match(/\/Date\((\d+)\)\//);
  if (dotNet) return new Date(Number(dotNet[1])).toISOString();
  return parseWmiDateTime(value);
}

async function readWindowsProcessMetricsBatch(pids) {
  if (!pids.length) return new Map();
  const idList = pids.join(",");
  const script = `Get-Process -Id ${idList} -ErrorAction SilentlyContinue | Select-Object Id,CPU,WorkingSet64,StartTime | ConvertTo-Json -Compress`;

  const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", script], {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return new Map();
  const parsed = JSON.parse(trimmed);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const out = new Map();
  const nowMs = Date.now();
  for (const row of rows) {
    const pid = Number(row.Id);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const startedAt = parseProcessStartTime(row.StartTime);
    const startedMs = startedAt ? Date.parse(startedAt) : NaN;
    const cpuSeconds = Number(row.CPU);
    const prev = lastProcessCpuSamples.get(pid);
    lastProcessCpuSamples.set(pid, { cpuUnits: cpuSeconds, at: nowMs });

    let cpuPercent = null;
    if (prev && Number.isFinite(cpuSeconds) && Number.isFinite(prev.cpuUnits)) {
      const deltaCpu = cpuSeconds - prev.cpuUnits;
      const deltaMs = nowMs - prev.at;
      const cpus = Math.max(1, os.cpus().length);
      if (deltaMs > 0 && deltaCpu >= 0) {
        cpuPercent = roundPercent((deltaCpu / (deltaMs / 1000) / cpus) * 100);
      }
    }

    out.set(pid, {
      cpu_percent: cpuPercent,
      memory_bytes: Number.isFinite(Number(row.WorkingSet64)) ? Number(row.WorkingSet64) : null,
      uptime_seconds: Number.isFinite(startedMs) ? Math.max(0, Math.floor((nowMs - startedMs) / 1000)) : null,
      started_at: startedAt,
      collected_at: new Date().toISOString(),
    });
  }
  return out;
}

async function collectProcessMetrics(pids) {
  const unique = [...new Set(pids.map((p) => Number(p)).filter((p) => Number.isFinite(p) && p > 0))];
  const out = new Map();
  if (!unique.length) return out;

  try {
    if (process.platform === "win32") {
      const batch = await readWindowsProcessMetricsBatch(unique);
      for (const [pid, metrics] of batch.entries()) out.set(pid, metrics);
      return out;
    }

    const results = await Promise.all(
      unique.map(async (pid) => {
        try {
          const metrics = await readLinuxProcessMetrics(pid);
          return metrics ? [pid, metrics] : null;
        } catch (_) {
          return null;
        }
      }),
    );
    for (const row of results) {
      if (!row) continue;
      out.set(row[0], row[1]);
    }
  } catch (_) {
    // best-effort
  }

  return out;
}

function metricsForPid(metricsByPid, pid) {
  const key = Number(pid);
  if (!Number.isFinite(key) || key <= 0) return undefined;
  return metricsByPid.get(key) || undefined;
}

module.exports = {
  AGENT_VERSION,
  buildHostFacts,
  collectNetworkInfo,
  collectSystemMetrics,
  collectProcessMetrics,
  metricsForPid,
  computeCpuPercentFromDelta,
  sampleOsCpuTimes,
};
