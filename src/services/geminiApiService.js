export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const FALLBACK_GEMINI_MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const MAX_TOTAL_REQUEST_MS = 25000;
const MAX_ATTEMPTS_PER_MODEL = 2;
const MAX_RETRY_DELAY_MS = 1000;

const getSafeProviderMessage = (message, apiKey) => {
    if (typeof message !== 'string') return undefined;
    return message
        .split(apiKey)
        .join('[REDACTED]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
};

const getRetryAfterMs = (response) => {
    const retryAfter = response.headers?.get?.('retry-after');
    if (!retryAfter) return null;

    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
        return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, seconds * 1000));
    }

    const retryAt = Date.parse(retryAfter);
    return Number.isFinite(retryAt)
        ? Math.min(MAX_RETRY_DELAY_MS, Math.max(0, retryAt - Date.now()))
        : null;
};

const isRetryableError = (error) =>
    error.code === 'AI_TIMEOUT' ||
    error.code === 'AI_NETWORK_ERROR' ||
    error.providerHttpStatus === 429 ||
    (error.providerHttpStatus >= 500 && error.providerHttpStatus <= 599);

const logFailover = (requestId, event, details) => {
    console.warn(`[Gemini] ${event}`, JSON.stringify({
        requestId: requestId || null,
        timestamp: new Date().toISOString(),
        ...details
    }));
};

const requestGeminiModel = async ({ apiKey, model, requestBody, fetchImpl, timeoutMs }) => {
    let response;
    try {
        response = await fetchImpl(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey
                },
                body: JSON.stringify(requestBody),
                signal: AbortSignal.timeout(timeoutMs)
            }
        );
    } catch (cause) {
        const error = new Error('Gemini network request failed');
        error.name = cause instanceof Error ? cause.name : 'NetworkError';
        error.code = error.name === 'TimeoutError' || error.name === 'AbortError'
            ? 'AI_TIMEOUT'
            : 'AI_NETWORK_ERROR';
        error.model = model;
        throw error;
    }

    let responseBody;
    let providerResponseParseFailed = false;
    try {
        responseBody = await response.json();
    } catch {
        providerResponseParseFailed = true;
    }

    if (!response.ok) {
        const providerError = responseBody?.error;
        const providerReasons = Array.isArray(providerError?.details)
            ? providerError.details
                .map((detail) => detail?.reason)
                .filter((reason) => typeof reason === 'string')
                .slice(0, 3)
            : [];
        const error = new Error('Gemini request failed');
        error.code = response.status === 404 ? 'AI_MODEL_NOT_FOUND' : 'AI_PROVIDER_ERROR';
        error.model = model;
        error.providerHttpStatus = response.status;
        error.providerStatus = typeof providerError?.status === 'string'
            ? providerError.status
            : undefined;
        error.providerReasons = providerReasons;
        error.providerMessage = getSafeProviderMessage(providerError?.message, apiKey);
        error.providerResponseParseFailed = providerResponseParseFailed;
        error.retryAfterMs = getRetryAfterMs(response);
        throw error;
    }

    return responseBody;
};

export const generateGeminiContent = async ({
    apiKey,
    model,
    requestBody,
    requestId,
    fetchImpl = fetch,
    maxTotalRequestMs = MAX_TOTAL_REQUEST_MS,
    maxAttemptsPerModel = MAX_ATTEMPTS_PER_MODEL,
    maxAttemptRequestMs = 10000
}) => {
    const startedAt = Date.now();
    const deadline = startedAt + maxTotalRequestMs;
    const modelsToTry = [...new Set([model, DEFAULT_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS])];
    const attemptedModels = [];
    let lastError;

    for (const currentModel of modelsToTry) {
        if (Date.now() >= deadline) break;
        let modelError;
        attemptedModels.push(currentModel);

        for (let attempt = 1; attempt <= maxAttemptsPerModel; attempt += 1) {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) break;

            try {
                return {
                    result: await requestGeminiModel({
                        apiKey,
                        model: currentModel,
                        requestBody,
                        fetchImpl,
                        timeoutMs: Math.min(maxAttemptRequestMs, remainingMs)
                    }),
                    model: currentModel
                };
            } catch (error) {
                lastError = error;
                modelError = error;

                if (error.code === 'AI_MODEL_NOT_FOUND' || !isRetryableError(error)) {
                    break;
                }

                if (attempt < maxAttemptsPerModel && Date.now() < deadline) {
                    const retryDelayMs = Math.min(
                        MAX_RETRY_DELAY_MS,
                        error.retryAfterMs ?? 350 * attempt,
                        Math.max(0, deadline - Date.now())
                    );
                    logFailover(requestId, 'retrying transient error', {
                        model: currentModel,
                        attempt,
                        nextAttempt: attempt + 1,
                        code: error.code,
                        httpStatus: error.providerHttpStatus || null,
                        providerStatus: error.providerStatus || null,
                        providerMessage: error.providerMessage || null,
                        retryDelayMs
                    });
                    if (retryDelayMs > 0) {
                        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
                    }
                }
            }
        }

        if (
            modelError &&
            modelError.code !== 'AI_MODEL_NOT_FOUND' &&
            !isRetryableError(modelError)
        ) {
            modelError.attemptedModels = attemptedModels;
            throw modelError;
        }

        const fallbackModel = modelsToTry[modelsToTry.indexOf(currentModel) + 1];
        if (fallbackModel && modelError && Date.now() < deadline) {
            logFailover(requestId, 'switching model after provider failure', {
                failedModel: currentModel,
                fallbackModel,
                code: modelError.code,
                httpStatus: modelError.providerHttpStatus || null,
                providerStatus: modelError.providerStatus || null,
                providerMessage: modelError.providerMessage || null
            });
        }
    }

    if (lastError) {
        lastError.attemptedModels = attemptedModels;
        lastError.retryBudgetExhausted = Date.now() >= deadline;
        throw lastError;
    }

    const error = new Error('Gemini retry time budget exhausted');
    error.code = 'AI_RETRY_BUDGET_EXHAUSTED';
    error.model = model;
    error.attemptedModels = attemptedModels;
    error.retryBudgetExhausted = true;
    throw error;
};
