const portalModel = require("./portalModel");
const { macKey } = require("./macAddress");
const { parseIpv4 } = require("./ipv4");

function trimQuery(value) {
  const s = String(value == null ? "" : value).trim();
  return s || null;
}

function parseLookupQuery(query) {
  const q = query && typeof query === "object" ? query : {};
  const hostname = trimQuery(q.hostname);
  const ec2Raw = trimQuery(q.ec2_instance_id);
  const macRaw = trimQuery(q.mac);
  const ipRaw = trimQuery(q.ip);
  const hostType = trimQuery(q.host_type) ? String(trimQuery(q.host_type)).toLowerCase() : null;

  if (!hostname && !ec2Raw && !macRaw && !ipRaw) {
    return { ok: false, error: "lookup_query_required" };
  }
  if (macRaw && !macKey(macRaw)) {
    return { ok: false, error: "invalid_mac" };
  }
  if (ipRaw && !parseIpv4(ipRaw)) {
    return { ok: false, error: "invalid_ip" };
  }
  if (hostType && hostType !== "injecto" && hostType !== "general") {
    return { ok: false, error: "unknown_host_type" };
  }

  return {
    ok: true,
    hostname,
    ec2_instance_id: ec2Raw,
    mac: macRaw ? macKey(macRaw) : null,
    ip: ipRaw ? parseIpv4(ipRaw) : null,
    host_type: hostType,
  };
}

function hostNameCandidates(rec) {
  const hf = rec && rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const network = hf.network && typeof hf.network === "object" ? hf.network : {};
  const ec2 = network.ec2 && typeof network.ec2 === "object" ? network.ec2 : {};
  const tags = ec2.tags && typeof ec2.tags === "object" ? ec2.tags : {};
  const operatorTags = rec && rec.tags && typeof rec.tags === "object" ? rec.tags : {};
  const names = [
    rec && rec.agent_id,
    hf.display_hostname,
    hf.hostname,
    tags.Name,
    ec2.local_hostname,
    operatorTags.name,
  ];
  const out = [];
  const seen = new Set();
  for (const n of names) {
    const s = String(n || "")
      .trim()
      .toLowerCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function hostnameMatches(rec, hostname) {
  const q = String(hostname || "")
    .trim()
    .toLowerCase();
  if (!q) return false;
  return hostNameCandidates(rec).includes(q);
}

function recHostType(rec) {
  const hf = rec && rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const injecto = hf.injecto && typeof hf.injecto === "object" ? hf.injecto : null;
  return portalModel.deriveHostType(injecto);
}

function recEc2InstanceId(rec) {
  const hf = rec && rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const network = hf.network && typeof hf.network === "object" ? hf.network : {};
  const ec2 = network.ec2 && typeof network.ec2 === "object" ? network.ec2 : {};
  const id = typeof ec2.instance_id === "string" ? ec2.instance_id.trim() : "";
  return id || null;
}

/**
 * Ranked host lookup for Dashboard. Empty matches is a miss (HTTP 200), not 404.
 */
function lookupHosts(records, query, opts) {
  const parsed = parseLookupQuery(query);
  if (!parsed.ok) return parsed;

  const list = Array.from(records || []);
  const typeFiltered = parsed.host_type ? list.filter((rec) => recHostType(rec) === parsed.host_type) : list;

  let hostnameMatchCount = 0;
  if (parsed.hostname) {
    for (const rec of typeFiltered) {
      if (hostnameMatches(rec, parsed.hostname)) hostnameMatchCount += 1;
    }
  }

  const matches = [];
  for (const rec of typeFiltered) {
    const matchedOn = [];
    let score = 0;

    if (parsed.ec2_instance_id) {
      const id = recEc2InstanceId(rec);
      if (id && id.toLowerCase() === parsed.ec2_instance_id.toLowerCase()) {
        score += 100;
        matchedOn.push("ec2_instance_id");
      }
    }

    if (parsed.mac) {
      const macs = portalModel.hostMacs(rec.host_facts);
      if (macs.some((m) => macKey(m) === parsed.mac)) {
        score += 80;
        matchedOn.push("mac");
      }
    }

    if (parsed.ip) {
      const ips = portalModel.hostIpList(rec);
      if (ips.includes(parsed.ip)) {
        score += 70;
        matchedOn.push("ip");
      }
    }

    if (parsed.hostname && hostnameMatches(rec, parsed.hostname)) {
      score += 40;
      matchedOn.push("hostname");
      if (hostnameMatchCount === 1) score += 10;
    }

    if (!matchedOn.length) continue;
    const item = portalModel.buildHostListItem(rec, opts);
    matches.push({ ...item, match_score: score, matched_on: matchedOn });
  }

  matches.sort((a, b) => {
    const ds = (b.match_score || 0) - (a.match_score || 0);
    if (ds) return ds;
    return String(a.agent_id || "").localeCompare(String(b.agent_id || ""));
  });

  return { ok: true, matches };
}

module.exports = {
  parseLookupQuery,
  lookupHosts,
  hostNameCandidates,
};
