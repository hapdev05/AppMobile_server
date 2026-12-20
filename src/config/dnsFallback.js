import dns from 'node:dns';

// Some ISP resolvers answer "not found" for valid hosts such as nominatim.openstreetmap.org.
// When DNS_FALLBACK_SERVERS is set, names the system resolver cannot find are retried there.
export const installDnsFallback = (servers = process.env.DNS_FALLBACK_SERVERS) => {
    const addresses = (servers || '').split(',').map((server) => server.trim()).filter(Boolean);
    if (addresses.length === 0) return false;

    const resolver = new dns.Resolver({ timeout: 2000, tries: 2 });
    resolver.setServers(addresses);
    const systemLookup = dns.lookup;

    const lookup = (hostname, options, callback) => {
        const done = typeof options === 'function' ? options : callback;
        const settings = typeof options === 'number' ? { family: options } : { ...(typeof options === 'object' && options) };

        systemLookup(hostname, settings, (error, ...result) => {
            const family = settings.family;
            if (error?.code !== 'ENOTFOUND' || family === 6 || family === 'IPv6') {
                done(error, ...result);
                return;
            }
            resolver.resolve4(hostname, (fallbackError, found) => {
                if (fallbackError || !found?.length) {
                    done(error);
                } else if (settings.all) {
                    done(null, found.map((address) => ({ address, family: 4 })));
                } else {
                    done(null, found[0], 4);
                }
            });
        });
    };

    // Keep the metadata util.promisify relies on.
    dns.lookup = Object.defineProperties(lookup, Object.getOwnPropertyDescriptors(systemLookup));
    return true;
};
