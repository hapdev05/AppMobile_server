const WINDOW_SECONDS = 5 * 60;
const BUCKET_COUNT = WINDOW_SECONDS + 1;
const LATENCY_BUCKET_UPPER_BOUNDS_MS = [50, 100, 200, 400, 800, 1500, 3000];

export const createApiTelemetry = ({
    now = Date.now,
    uptime = () => process.uptime(),
    memoryUsage = () => process.memoryUsage()
} = {}) => {
    const buckets = Array.from({ length: BUCKET_COUNT }, () => ({
        second: -1,
        requests: 0,
        clientErrors: 0,
        serverErrors: 0,
        latencyBuckets: Array(LATENCY_BUCKET_UPPER_BOUNDS_MS.length + 1).fill(0)
    }));

    const recordRequest = ({ statusCode, durationMs }, timestamp = now()) => {
        const second = Math.floor(timestamp / 1000);
        const bucket = buckets[second % BUCKET_COUNT];
        if (bucket.second !== second) {
            bucket.second = second;
            bucket.requests = 0;
            bucket.clientErrors = 0;
            bucket.serverErrors = 0;
            bucket.latencyBuckets.fill(0);
        }

        bucket.requests += 1;
        if (statusCode >= 400 && statusCode < 500) bucket.clientErrors += 1;
        if (statusCode >= 500) bucket.serverErrors += 1;

        const safeDuration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
        const latencyBucket = LATENCY_BUCKET_UPPER_BOUNDS_MS.findIndex((limit) => safeDuration <= limit);
        bucket.latencyBuckets[latencyBucket === -1 ? LATENCY_BUCKET_UPPER_BOUNDS_MS.length : latencyBucket] += 1;
    };

    const getSnapshot = (timestamp = now()) => {
        const currentSecond = Math.floor(timestamp / 1000);
        const firstIncludedSecond = currentSecond - WINDOW_SECONDS + 1;
        const totals = {
            requests: 0,
            clientErrors: 0,
            serverErrors: 0,
            latencyBuckets: Array(LATENCY_BUCKET_UPPER_BOUNDS_MS.length + 1).fill(0)
        };

        buckets.forEach((bucket) => {
            if (bucket.second < firstIncludedSecond || bucket.second > currentSecond) return;
            totals.requests += bucket.requests;
            totals.clientErrors += bucket.clientErrors;
            totals.serverErrors += bucket.serverErrors;
            bucket.latencyBuckets.forEach((count, index) => {
                totals.latencyBuckets[index] += count;
            });
        });

        const latencySampleCount = totals.latencyBuckets.reduce((sum, count) => sum + count, 0);
        const p95Rank = latencySampleCount ? Math.ceil(latencySampleCount * 0.95) : 0;
        let cumulativeLatencyCount = 0;
        let p95LatencyMs = null;
        let p95LatencyAbove3Seconds = false;
        if (latencySampleCount) {
            totals.latencyBuckets.some((count, index) => {
                cumulativeLatencyCount += count;
                if (cumulativeLatencyCount < p95Rank) return false;
                p95LatencyMs = LATENCY_BUCKET_UPPER_BOUNDS_MS[index] ?? null;
                p95LatencyAbove3Seconds = index === LATENCY_BUCKET_UPPER_BOUNDS_MS.length;
                return true;
            });
        }

        const memory = memoryUsage();
        return {
            generatedAt: new Date(timestamp).toISOString(),
            windowSeconds: WINDOW_SECONDS,
            scope: 'single_process',
            requests: totals.requests,
            clientErrors: totals.clientErrors,
            serverErrors: totals.serverErrors,
            p95LatencyUpperBoundMs: p95LatencyMs,
            p95LatencyAbove3Seconds,
            latencySampleCount,
            uptimeSeconds: Math.floor(uptime()),
            memory: {
                rssBytes: memory.rss,
                heapUsedBytes: memory.heapUsed,
                heapTotalBytes: memory.heapTotal
            }
        };
    };

    return { recordRequest, getSnapshot };
};

const apiTelemetry = createApiTelemetry();

export const recordApiRequest = (...args) => apiTelemetry.recordRequest(...args);
export const getApiTelemetrySnapshot = (...args) => apiTelemetry.getSnapshot(...args);
