import { randomUUID } from 'node:crypto';
import { db } from '../../config/firebase.js';
import { getOrdersForCustomer } from '../../utils/customerOrderAccess.js';
import { buildAssistantOrderCards } from '../../utils/customerAssistantOrders.js';
import { generateOrderAssistantReply } from '../../services/orderAssistantService.js';
import { DEFAULT_GEMINI_MODEL } from '../../services/geminiApiService.js';

const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_ITEMS = 6;
const askOrderAssistant = async (req, res) => {
    const requestStartedAt = Date.now();
    let phaseStartedAt = requestStartedAt;
    const requestId = randomUUID();
    const body = req.body || {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({
            error: `message must contain between 1 and ${MAX_MESSAGE_LENGTH} characters`
        });
    }

    const history = body.history || [];
    if (!Array.isArray(history) || history.length > MAX_HISTORY_ITEMS ||
        history.some((item) =>
            !['user', 'assistant'].includes(item?.role) ||
            typeof item?.text !== 'string' ||
            item.text.length > MAX_MESSAGE_LENGTH
        )) {
        return res.status(400).json({
            error: 'history must contain up to 6 valid conversation messages'
        });
    }

    let phase = 'loading_customer_orders';
    try {
        const snapshot = await db.ref('orders').once('value');
        const customerOrders = getOrdersForCustomer(snapshot.val(), req.user);
        const assistantOrders = customerOrders.slice(0, 20);
        const safeOrders = assistantOrders.map((order) => ({
            orderId: order.orderId,
            orderName: order.orderName,
            price: order.price,
            status: order.status,
            createdAt: order.createdAt
        }));

        phase = 'calling_gemini';
        phaseStartedAt = Date.now();
        const answer = await generateOrderAssistantReply({
            message,
            history,
            orders: safeOrders,
            requestId
        });
        const relatedOrders = buildAssistantOrderCards(message, answer, assistantOrders);

        console.info('[Gemini][customer-assistant] request succeeded', JSON.stringify({
            requestId,
            timestamp: new Date().toISOString(),
            elapsedMs: Date.now() - requestStartedAt,
            geminiDurationMs: Date.now() - phaseStartedAt
        }));
        return res.status(200).json({ answer, relatedOrders });
    } catch (error) {
        const isNotConfigured = error.code === 'AI_NOT_CONFIGURED';
        const diagnostic = {
            requestId,
            timestamp: new Date().toISOString(),
            phase,
            code: error.code || 'AI_REQUEST_FAILED',
            errorName: error instanceof Error ? error.name : 'UnknownError',
            model: error.model || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
            providerHttpStatus: error.providerHttpStatus || null,
            providerStatus: error.providerStatus || null,
            providerReasons: error.providerReasons || [],
            providerMessage: error.providerMessage || null,
            providerResponseParseFailed: Boolean(error.providerResponseParseFailed),
            attemptedModels: error.attemptedModels || [error.model || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL],
            retryBudgetExhausted: Boolean(error.retryBudgetExhausted),
            elapsedMs: Date.now() - requestStartedAt,
            phaseDurationMs: Date.now() - phaseStartedAt
        };
        console.error(
            isNotConfigured ? '[Gemini][customer-assistant] not configured' : '[Gemini][customer-assistant] request failed',
            JSON.stringify(diagnostic)
        );

        return res.status(isNotConfigured ? 503 : 502).json({
            error: isNotConfigured
                ? 'Trợ lý AI chưa được cấu hình trên máy chủ'
                : 'Trợ lý chưa thể trả lời lúc này. Vui lòng thử lại sau.',
            requestId
        });
    }
};

export { askOrderAssistant };
