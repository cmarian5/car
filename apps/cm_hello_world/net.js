'use strict';
/**
 * net.js - finds internet addresses. The head unit's own resolver does not reach the internet: apps ask the DNS
 * servers that mgu-uplink writes to its lease file while it is online. Without that file (a PC) the system is asked.
 */
const dns = require('dns');
const fs = require('fs');
const net = require('net');

const LEASE = '/run/mgu-uplink/lease.json';
function servers(file) {
    try { return JSON.parse(fs.readFileSync(file || LEASE, 'utf8')).dns.filter((s) => net.isIP(s)); } catch (e) { return []; }
}

/** The "lookup" option of http.get, https.get and net.connect. */
function lookup(host, opts, cb) {
    const done = typeof opts === 'function' ? opts : cb, o = typeof opts === 'object' && opts ? opts : {};
    const ok = (ip) => (o.all ? done(null, [{ address: ip, family: 4 }]) : done(null, ip, 4));
    if (net.isIPv4(host)) { ok(host); return; }
    const list = servers();
    if (!list.length) { dns.lookup(host, { family: 4 }, (e, ip) => (e ? done(e) : ok(ip))); return; }
    const r = new dns.Resolver();
    r.setServers(list);
    r.resolve4(host, (e, ips) => (e || !ips.length ? done(e || new Error('no address for ' + host)) : ok(ips[0])));
}

module.exports = { lookup, servers };
