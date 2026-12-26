import assert from "node:assert/strict";
import {
  resolveCustomDnsServers,
  sanitizeMongoErrorMessage
} from "./database";

// 1. Native DNS default when unset / blank / invalid
assert.equal(resolveCustomDnsServers(undefined), null);
assert.equal(resolveCustomDnsServers(""), null);
assert.equal(resolveCustomDnsServers("   "), null);
assert.equal(resolveCustomDnsServers("not-an-ip, invalid"), null);

// 2. Opt-in valid IPv4/IPv6 DNS servers
assert.deepEqual(resolveCustomDnsServers("8.8.8.8, 1.1.1.1"), ["8.8.8.8", "1.1.1.1"]);
assert.deepEqual(resolveCustomDnsServers("8.8.8.8,bad-value,1.1.1.1"), ["8.8.8.8", "1.1.1.1"]);

// 3. Redacts MongoDB URIs and credentials from error messages
const leaked = "Failed connecting to mongodb+srv://user:supersecret@cluster.example.net/twiggy";
assert.equal(
  sanitizeMongoErrorMessage(leaked),
  "Failed connecting to mongodb://[REDACTED]"
);
assert.equal(
  sanitizeMongoErrorMessage("mongodb://admin:pass@127.0.0.1:27017/twiggy refused"),
  "mongodb://[REDACTED] refused"
);
assert.equal(
  sanitizeMongoErrorMessage("querySrv ECONNREFUSED _mongodb._tcp.example"),
  "querySrv ECONNREFUSED _mongodb._tcp.example"
);

console.log("PASS: database DNS opt-in and error sanitization tests");
