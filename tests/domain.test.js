import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildRouteOptions,
    getDeliveryEstimate,
    isLocationFresh,
    resolveRecipientCoordinates
} from '../src/services/deliveryEstimateService.js';
import {
    getOrdersForCustomer,
    isOrderOwnedByCustomer
} from '../src/utils/customerOrderAccess.js';
import { buildAssistantOrderCards } from '../src/utils/customerAssistantOrders.js';
import { serializeUser } from '../src/utils/userSerialization.js';
import { validateUserProfile } from '../src/utils/userProfileValidation.js';
import { isOrderAssignedToShipper } from '../src/utils/shipperOrderAccess.js';
import { validateCreateOrderInput } from '../src/utils/orderValidation.js';
import { getSavedRecipientCoordinates } from '../src/utils/recipientLocation.js';
import { getOrderPhotoUploadOptions } from '../src/utils/orderPhotoStorage.js';
import { parseImageDataUrls } from '../src/utils/imageDataUrl.js';
import { getOrderStatusCategory } from '../src/utils/orderStatus.js';
import { getOrderSlaInsights } from '../src/services/orderSlaService.js';
import {
    buildAdminCopilotDataAnswer,
    buildAdminOperationalInsights
} from '../src/services/adminOperationalInsightsService.js';
import { DEFAULT_GEMINI_MODEL, generateGeminiContent } from '../src/services/geminiApiService.js';
import { uploadCloudinaryImage } from '../src/services/cloudinaryImageService.js';
import { v2 as cloudinary } from 'cloudinary';
import {
    buildShipperRouteOptions,
    encodeFlexiblePolyline,
    geocodeShipperAddress,
    getDistanceMeters,
    getShipperDirections,
    parseMapCoordinates,
    reverseGeocodeShipperLocation
} from '../src/services/shipperMapService.js';
import {
    createDeliveryOtp,
    getCustomerDeliveryOtp,
    matchesDeliveryOtp,
    recordDeliveryOtpFailure
} from '../src/services/deliveryOtpService.js';
import {
    calculateRouteLegs,
    orderRouteStops,
    recommendRouteStops
} from '../src/services/shipperRoutePlanService.js';
import { createApiTelemetry } from '../src/services/apiTelemetryService.js';
import {
    generateOrderAssistantReply,
    isGeminiConfigured
} from '../src/services/orderAssistantService.js';

test('Gemini assistant accepts only a non-empty, non-placeholder API key', async () => {
    const previousApiKey = process.env.GEMINI_API_KEY;
    try {
        delete process.env.GEMINI_API_KEY;
        assert.equal(isGeminiConfigured(), false);
        await assert.rejects(
            generateOrderAssistantReply({ message: 'Hello', history: [], orders: [] }),
            { code: 'AI_NOT_CONFIGURED' }
        );

        process.env.GEMINI_API_KEY = ' your_gemini_api_key ';
        assert.equal(isGeminiConfigured(), false);

        process.env.GEMINI_API_KEY = '  test-api-key  ';
        assert.equal(isGeminiConfigured(), true);
    } finally {
        if (previousApiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previousApiKey;
    }
});

test('Gemini provider errors retain safe status and reason details without logging secrets', async () => {
    const previousApiKey = process.env.GEMINI_API_KEY;
    const previousFetch = global.fetch;
    try {
        process.env.GEMINI_API_KEY = 'test-secret-that-must-not-be-logged';
        global.fetch = async () => ({
            ok: false,
            status: 403,
            json: async () => ({
                error: {
                    status: 'PERMISSION_DENIED',
                    details: [{ reason: 'API_KEY_INVALID' }]
                }
            })
        });
        await assert.rejects(
            generateOrderAssistantReply({ message: 'Hello', history: [], orders: [] }),
            {
                code: 'AI_PROVIDER_ERROR',
                providerHttpStatus: 403,
                providerStatus: 'PERMISSION_DENIED',
                providerReasons: ['API_KEY_INVALID'],
                providerResponseParseFailed: false
            }
        );
    } finally {
        if (previousApiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previousApiKey;
        global.fetch = previousFetch;
    }
});

test('customer assistant ignores Gemini thought parts and cleans markdown from user-facing text', async () => {
    const previousApiKey = process.env.GEMINI_API_KEY;
    const previousFetch = global.fetch;
    try {
        process.env.GEMINI_API_KEY = 'test-api-key';
        global.fetch = async (_url, options) => {
            const requestBody = JSON.parse(options.body);
            assert.match(requestBody.systemInstruction.parts[0].text, /không dùng Markdown/);
            return {
                ok: true,
                json: async () => ({
                    candidates: [{
                        content: {
                            parts: [
                                { thought: true, text: '**nội dung suy nghĩ nội bộ**' },
                                { text: '**Đơn hàng** của bạn\n*Đang giao*' }
                            ]
                        }
                    }]
                })
            };
        };

        const answer = await generateOrderAssistantReply({
            message: 'Tôi cần hướng dẫn sử dụng dịch vụ.',
            history: [],
            orders: []
        });
        assert.equal(answer, 'Đơn hàng của bạn\nĐang giao');

        global.fetch = async () => ({
            ok: true,
            json: async () => ({
                candidates: [{
                    content: { parts: [{ text: "(let's check dates):\n•" }] }
                }]
            })
        });
        await assert.rejects(
            generateOrderAssistantReply({
                message: 'Tôi cần hướng dẫn sử dụng dịch vụ.',
                history: [],
                orders: []
            }),
            { code: 'AI_EMPTY_RESPONSE' }
        );

        global.fetch = async () => ({
            ok: true,
            json: async () => ({
                candidates: [{
                    content: { parts: [{ text: '***   \n' }] }
                }]
            })
        });
        await assert.rejects(
            generateOrderAssistantReply({
                message: 'Xin chào',
                history: [],
                orders: []
            }),
            { code: 'AI_EMPTY_RESPONSE' }
        );
    } finally {
        if (previousApiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previousApiKey;
        global.fetch = previousFetch;
    }
});

test('customer assistant answers order status, matching orders, and fee questions without Gemini', async () => {
    const previousApiKey = process.env.GEMINI_API_KEY;
    const previousFetch = global.fetch;
    try {
        delete process.env.GEMINI_API_KEY;
        let fetchCalled = false;
        global.fetch = async () => {
            fetchCalled = true;
            throw new Error('Gemini should not be needed for deterministic customer queries');
        };
        const orders = [
            { orderId: '203', status: 'Đang giao', price: 25000 },
            { orderId: '202', status: 'Đã giao', price: 18000 }
        ];

        assert.match(
            await generateOrderAssistantReply({
                message: 'Đơn gần nhất của tôi đang ở đâu?',
                history: [],
                orders
            }),
            /#203.*Đang giao/
        );
        assert.match(
            await generateOrderAssistantReply({
                message: 'Tôi muốn xem các đơn đang giao',
                history: [],
                orders
            }),
            /1 đơn phù hợp.*#203: Đang giao/
        );
        assert.match(
            await generateOrderAssistantReply({
                message: 'Phí giao hàng được tính thế nào?',
                history: [],
                orders
            }),
            /khoảng cách, trọng lượng và kích thước/
        );
        assert.equal(fetchCalled, false);
    } finally {
        if (previousApiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previousApiKey;
        global.fetch = previousFetch;
    }
});

test('Gemini retries a missing configured model with the stable model and logs a safe request ID', async () => {
    const previousConsoleWarn = console.warn;
    const warnings = [];
    const requestedUrls = [];
    const apiKey = 'test-secret-that-must-not-be-logged';
    try {
        console.warn = (...args) => warnings.push(args);
        const response = await generateGeminiContent({
            apiKey,
            model: 'gemini-2.5-flash',
            requestId: 'test-request-id',
            requestBody: { contents: [] },
            fetchImpl: async (url) => {
                requestedUrls.push(url);
                if (requestedUrls.length === 1) {
                    return {
                        ok: false,
                        status: 404,
                        json: async () => ({
                            error: {
                                status: 'NOT_FOUND',
                                message: 'models/gemini-2.5-flash is not found for API version v1beta',
                                details: []
                            }
                        })
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ candidates: [{ content: { parts: [{ text: 'Hello' }] } }] })
                };
            }
        });

        assert.equal(response.model, DEFAULT_GEMINI_MODEL);
        assert.equal(requestedUrls.length, 2);
        assert.match(requestedUrls[0], /gemini-2\.5-flash:generateContent/);
        assert.ok(requestedUrls[1].includes(`${DEFAULT_GEMINI_MODEL}:generateContent`));
        assert.equal(JSON.stringify(warnings).includes('test-request-id'), true);
        assert.equal(JSON.stringify(warnings).includes(apiKey), false);
        assert.equal(JSON.stringify(warnings).includes('is not found'), true);
    } finally {
        console.warn = previousConsoleWarn;
    }
});

test('Gemini retries transient overload and fails over to another stable model', async () => {
    const previousConsoleWarn = console.warn;
    const warnings = [];
    const requestedModels = [];
    try {
        console.warn = (...args) => warnings.push(args);
        const response = await generateGeminiContent({
            apiKey: 'test-api-key',
            model: DEFAULT_GEMINI_MODEL,
            requestId: 'transient-request-id',
            requestBody: { contents: [] },
            fetchImpl: async (url) => {
                const requestedModel = url.match(/models\/([^:]+)/)?.[1];
                requestedModels.push(requestedModel);
                if (requestedModels.length <= 2) {
                    return {
                        ok: false,
                        status: 503,
                        headers: new Headers(),
                        json: async () => ({
                            error: {
                                status: 'UNAVAILABLE',
                                message: 'Temporary model overload',
                                details: []
                            }
                        })
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ candidates: [{ content: { parts: [{ text: 'Recovered' }] } }] })
                };
            }
        });

        assert.equal(response.model, 'gemini-3.6-flash');
        assert.deepEqual(requestedModels, [
            'gemini-3.8-flash',
            'gemini-3.8-flash',
            'gemini-3.6-flash'
        ]);
        assert.equal(JSON.stringify(warnings).includes('transient-request-id'), true);
        assert.equal(JSON.stringify(warnings).includes('Temporary model overload'), true);
    } finally {
        console.warn = previousConsoleWarn;
    }
});

test('customer assistant tries the third model after provider overload followed by a timeout', async () => {
    const previousApiKey = process.env.GEMINI_API_KEY;
    const previousModel = process.env.GEMINI_MODEL;
    const previousFetch = global.fetch;
    const previousTimeout = AbortSignal.timeout;
    const requestedModels = [];
    const requestedTimeouts = [];
    try {
        process.env.GEMINI_API_KEY = 'test-api-key';
        delete process.env.GEMINI_MODEL;
        AbortSignal.timeout = (milliseconds) => {
            requestedTimeouts.push(milliseconds);
            return previousTimeout(10000);
        };
        global.fetch = async (input) => {
            const model = new URL(input).pathname.match(/models\/([^:]+)/)?.[1];
            requestedModels.push(model);
            if (requestedModels.length === 1) {
                return {
                    ok: false,
                    status: 503,
                    headers: new Headers(),
                    json: async () => ({
                        error: { status: 'UNAVAILABLE', message: 'Temporary overload' }
                    })
                };
            }
            if (requestedModels.length === 2) {
                const timeoutError = new Error('Request timed out');
                timeoutError.name = 'TimeoutError';
                throw timeoutError;
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{ content: { parts: [{ text: 'Đơn hàng đang được xử lý.' }] } }]
                })
            };
        };

        const answer = await generateOrderAssistantReply({
            message: 'Hướng dẫn chung về dịch vụ vận chuyển',
            history: [],
            orders: [],
            requestId: 'customer-assistant-fallback-test'
        });

        assert.equal(answer, 'Đơn hàng đang được xử lý.');
        assert.deepEqual(requestedModels, [
            'gemini-3.8-flash',
            'gemini-3.6-flash',
            'gemini-3.5-flash-lite'
        ]);
        assert.deepEqual(requestedTimeouts, [4500, 4500, 4500]);
    } finally {
        AbortSignal.timeout = previousTimeout;
        if (previousApiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previousApiKey;
        if (previousModel === undefined) delete process.env.GEMINI_MODEL;
        else process.env.GEMINI_MODEL = previousModel;
        global.fetch = previousFetch;
    }
});

test('Gemini does not retry or fail over for non-transient provider errors', async () => {
    let requestCount = 0;
    await assert.rejects(
        generateGeminiContent({
            apiKey: 'test-api-key',
            model: DEFAULT_GEMINI_MODEL,
            requestBody: { contents: [] },
            fetchImpl: async () => {
                requestCount += 1;
                return {
                    ok: false,
                    status: 403,
                    headers: new Headers(),
                    json: async () => ({
                        error: { status: 'PERMISSION_DENIED', message: 'API key is not authorized' }
                    })
                };
            }
        }),
        (error) => {
            assert.equal(error.providerHttpStatus, 403);
            assert.deepEqual(error.attemptedModels, [DEFAULT_GEMINI_MODEL]);
            return true;
        }
    );
    assert.equal(requestCount, 1);
});

test('customer order access scopes new orders by id and legacy orders by email or username', () => {
    const customer = { idUser: 7, email: 'person@example.com', username: 'person' };
    const orders = {
        owned: { customerId: 7, username: 'another-person', createdAt: '2026-03-02' },
        other: { customerId: 8, customerEmail: 'person@example.com' },
        legacyEmail: { customerEmail: 'PERSON@example.com', createdAt: '2026-03-01' },
        legacyUsername: { username: 'person' },
        empty: null
    };

    assert.equal(isOrderOwnedByCustomer(orders.owned, customer), true);
    assert.equal(isOrderOwnedByCustomer(orders.other, customer), false);
    assert.deepEqual(
        getOrdersForCustomer(orders, customer).map((order) => order.orderId),
        ['owned', 'legacyEmail', 'legacyUsername']
    );
    assert.deepEqual(getOrdersForCustomer(null, customer), []);
});

test('assistant order cards only include referenced customer orders and their safe photo', () => {
    const orders = [
        {
            orderId: '203',
            orderName: 'Gói hàng mới nhất',
            status: 'Đang giao',
            price: 25000,
            packagePhotos: ['https://images.example.com/order-203.jpg']
        },
        {
            orderId: '202',
            orderName: 'Gói hàng cũ',
            status: 'Đã giao',
            price: 18000,
            packagePhotos: ['data:image/png;base64,private']
        }
    ];

    assert.deepEqual(
        buildAssistantOrderCards('Đơn gần nhất của tôi thế nào?', 'Đơn #203 đang được giao.', orders),
        [{
            orderId: '203',
            orderName: 'Gói hàng mới nhất',
            status: 'Đang giao',
            price: 25000,
            createdAt: null,
            imageUrl: 'https://images.example.com/order-203.jpg'
        }]
    );
    assert.deepEqual(
        buildAssistantOrderCards('Cho xem các đơn đã giao', '', orders).map((order) => order.orderId),
        ['202']
    );
    assert.deepEqual(buildAssistantOrderCards('Phí giao hàng tính thế nào?', '', orders), []);
});

test('user serialization never exposes the stored password', () => {
    assert.deepEqual(
        serializeUser({ idUser: 1, userName: 'customer', password: 'secret' }),
        { idUser: 1, userName: 'customer' }
    );
});

test('user profile validation trims allowed fields and rejects invalid values', () => {
    assert.deepEqual(
        validateUserProfile({
            userName: '  Minh Anh ',
            phone: '  +84901234567 ',
            address: '  Hà Nội  ',
            role: 'admin'
        }),
        {
            value: {
                userName: 'Minh Anh',
                phone: '+84901234567',
                address: 'Hà Nội'
            }
        }
    );
    assert.match(validateUserProfile({ userName: 'A' }).error, /2 đến 60/);
    assert.match(validateUserProfile({ userName: 'Minh', phone: 'invalid' }).error, /điện thoại/);
    assert.match(validateUserProfile({ userName: 'Minh', address: 'x'.repeat(251) }).error, /250 ký tự/);
});

test('shipper assignment accepts numeric IDs stored as numbers or strings', () => {
    assert.equal(isOrderAssignedToShipper({ shipperId: '42' }, 42), true);
    assert.equal(isOrderAssignedToShipper({ shipperId: 7 }, '7'), true);
    assert.equal(isOrderAssignedToShipper({ shipperId: 7 }, 8), false);
    assert.equal(isOrderAssignedToShipper({ shipperId: null }, 0), false);
});

test('order validation rejects missing data and non-positive prices', () => {
    const validOrder = {
        orderName: 'Package',
        price: 25000,
        sender: { name: 'Sender', phone: '0123456789', address: 'Sender address' },
        recipient: { name: 'Receiver', phone: '0987654321', address: 'Receiver address' }
    };

    assert.equal(validateCreateOrderInput(validOrder), null);
    assert.match(validateCreateOrderInput({ ...validOrder, price: 0 }), /positive number/);
    assert.match(
        validateCreateOrderInput({
            ...validOrder,
            sender: { ...validOrder.sender, address: ' ' }
        }),
        /Missing recipient or sender information/
    );
    assert.equal(
        validateCreateOrderInput({
            ...validOrder,
            recipient: { ...validOrder.recipient, latitude: 10.8, longitude: 106.6 }
        }),
        null
    );
    assert.match(
        validateCreateOrderInput({
            ...validOrder,
            recipient: { ...validOrder.recipient, latitude: 10.8 }
        }),
        /coordinates/
    );
});

test('saved recipient coordinates accept supported shapes and reject out-of-range values', () => {
    assert.deepEqual(
        getSavedRecipientCoordinates({ latitude: '10.8', longitude: '106.6' }),
        { latitude: 10.8, longitude: 106.6 }
    );
    assert.deepEqual(
        getSavedRecipientCoordinates({ location: { lat: 10.8, long: 106.6 } }),
        { latitude: 10.8, longitude: 106.6 }
    );
    assert.equal(getSavedRecipientCoordinates({ latitude: 91, longitude: 106.6 }), null);
});

test('order photos are stored in an order-specific Cloudinary folder', () => {
    assert.deepEqual(
        getOrderPhotoUploadOptions('order-123', 1),
        {
            folder: 'ghtk/orders/order-123',
            public_id: 'package-photo-2',
            overwrite: false,
            resource_type: 'image'
        }
    );
});

test('batch photo parsing does not use array indexes as image size limits', () => {
    const parsedPhotos = parseImageDataUrls([
        'data:image/jpeg;base64,AQ==',
        'data:image/png;base64,Ag=='
    ]);

    assert.deepEqual(
        parsedPhotos.map(({ buffer, mimeType }) => ({ bytes: buffer.length, mimeType })),
        [
            { bytes: 1, mimeType: 'image/jpeg' },
            { bytes: 1, mimeType: 'image/png' }
        ]
    );
});

test('Cloudinary image upload signs the order folder and returns its secure URL', async () => {
    const credentials = {
        cloud_name: 'test-cloud',
        api_key: 'test-api-key',
        api_secret: 'test-api-secret'
    };
    let requestUrl;
    let requestBody;

    const secureUrl = await uploadCloudinaryImage({
        buffer: Buffer.from('test-image'),
        mimeType: 'image/jpeg',
        credentials,
        orderId: 'order-123',
        photoIndex: 0,
        fetchImpl: async (url, options) => {
            requestUrl = url;
            requestBody = options.body;
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                text: async () => JSON.stringify({
                    secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/test.jpg'
                })
            };
        }
    });

    const signedParameters = {
        folder: 'ghtk/orders/order-123',
        public_id: 'package-photo-1',
        overwrite: false,
        timestamp: Number(requestBody.get('timestamp'))
    };
    assert.equal(requestUrl, 'https://api.cloudinary.com/v1_1/test-cloud/image/upload');
    assert.equal(requestBody.get('api_key'), credentials.api_key);
    assert.equal(requestBody.get('overwrite'), 'false');
    assert.equal(
        requestBody.get('signature'),
        cloudinary.utils.api_sign_request(signedParameters, credentials.api_secret)
    );
    assert.equal(requestBody.get('file').type, 'image/jpeg');
    assert.equal(requestBody.get('file').name, 'package-photo-1.jpg');
    assert.equal(secureUrl, 'https://res.cloudinary.com/test-cloud/image/upload/test.jpg');
});

test('Cloudinary upload preserves provider details for forbidden responses', async () => {
    await assert.rejects(
        uploadCloudinaryImage({
            buffer: Buffer.from('test-image'),
            mimeType: 'image/png',
            credentials: {
                cloud_name: 'test-cloud',
                api_key: 'test-api-key',
                api_secret: 'test-api-secret'
            },
            orderId: 'order-403',
            photoIndex: 0,
            fetchImpl: async () => ({
                ok: false,
                status: 403,
                headers: new Headers({ 'x-request-id': 'test-request-id' }),
                text: async () => JSON.stringify({
                    error: { message: 'Upload permission denied', code: 'UPLOAD_FORBIDDEN' }
                })
            })
        }),
        (error) => {
            assert.equal(error.http_code, 403);
            assert.equal(error.message, 'Upload permission denied');
            assert.equal(error.code, 'UPLOAD_FORBIDDEN');
            assert.equal(error.request_id, 'test-request-id');
            return true;
        }
    );
});

test('order status categories recognize Vietnamese and legacy API values', () => {
    assert.equal(getOrderStatusCategory('Chờ xác nhận'), 'pending');
    assert.equal(getOrderStatusCategory('approved'), 'shipping');
    assert.equal(getOrderStatusCategory('Đang giao'), 'shipping');
    assert.equal(getOrderStatusCategory('Đã giao'), 'completed');
    assert.equal(getOrderStatusCategory('Đã huỷ'), 'cancelled');
    assert.equal(getOrderStatusCategory('unknown'), 'unknown');
});

test('SLA insights classify overdue, at-risk, and on-time deliveries against the 48-hour deadline', () => {
    const now = Date.parse('2026-03-03T00:00:00.000Z');
    const insights = getOrderSlaInsights([
        {
            orderId: 'overdue',
            status: 'Đang giao',
            createdAt: '2026-03-01T00:00:00.000Z',
            recipient: { address: '12 Main St, District 1, Ho Chi Minh City' }
        },
        {
            orderId: 'at-risk',
            status: 'Đã xác nhận',
            createdAt: '2026-03-01T12:00:00.000Z'
        },
        {
            orderId: 'delivered-on-time',
            status: 'Đã giao',
            createdAt: '2026-03-01T00:00:00.000Z',
            deliveredAt: '2026-03-02T00:00:00.000Z'
        },
        {
            orderId: 'delivered-late',
            status: 'Đã giao',
            createdAt: '2026-03-01T00:00:00.000Z',
            deliveredAt: '2026-03-04T00:00:00.000Z'
        }
    ], { now });

    assert.equal(insights.slaHours, 48);
    assert.deepEqual(insights.metrics, {
        totalOrders: 4,
        eligibleOrders: 4,
        deliveredOrders: 2,
        deliverySuccessRatePercent: 50,
        measurableDeliveredOrders: 2,
        deliveredOnTime: 1,
        deliveredLate: 1,
        onTimeRatePercent: 50,
        overdueOpenOrders: 1,
        atRiskOpenOrders: 1
    });
    assert.equal(insights.atRiskOrders[0].orderId, 'overdue');
    assert.equal(insights.atRiskOrders[0].riskReason, 'Đã vượt quá hạn SLA 48 giờ');
    assert.equal(insights.atRiskOrders[1].orderId, 'at-risk');
    assert.match(insights.atRiskOrders[1].riskReason, /12 giờ/);
    assert.equal(insights.atRiskOrders[0].deliveryArea, 'District 1, Ho Chi Minh City');

    const privateAddress = getOrderSlaInsights([{
        orderId: 'private-area',
        status: 'Đang giao',
        createdAt: '2026-03-01T00:00:00.000Z',
        recipient: { address: '12 Main St, District 1' }
    }], { now }).analyzedOrders[0].deliveryArea;
    assert.equal(privateAddress, 'District 1');
});

test('admin operational insights expose explainable risk signals and active delivery hotspots', () => {
    const now = Date.parse('2026-03-03T00:00:00.000Z');
    const insights = buildAdminOperationalInsights([
        {
            orderId: 'overdue-1',
            status: 'Đang giao',
            shipperId: 9,
            createdAt: '2026-03-01T00:00:00.000Z',
            statusUpdatedAt: '2026-03-02T18:00:00.000Z',
            recipient: { address: '12 Main St, District 1, Ho Chi Minh City' },
            shipperLocation: { updatedAt: '2026-03-02T23:00:00.000Z' }
        },
        {
            orderId: 'risk-1',
            status: 'Đã xác nhận',
            shipperId: 9,
            createdAt: '2026-03-01T12:00:00.000Z',
            recipient: { address: '25 Other St, District 1, Ho Chi Minh City' }
        },
        {
            orderId: 'normal-1',
            status: 'Đang giao',
            shipperId: 9,
            createdAt: '2026-03-02T00:00:00.000Z',
            recipient: { address: '3 Central Rd, District 3, Ho Chi Minh City' },
            shipperLocation: {
                latitude: 10.77,
                longitude: 106.7,
                updatedAt: '2026-03-02T23:55:00.000Z'
            }
        },
        {
            orderId: 'delivered-1',
            status: 'Đã giao',
            shipperId: 8,
            createdAt: '2026-03-01T00:00:00.000Z',
            deliveredAt: '2026-03-02T00:00:00.000Z',
            recipient: { address: '5 Central Rd, District 3, Ho Chi Minh City' }
        },
        {
            orderId: 'cancelled-1',
            status: 'Đã hủy',
            createdAt: '2026-03-01T00:00:00.000Z',
            recipient: { address: '8 Other St, District 1, Ho Chi Minh City' }
        }
    ], { now });

    assert.equal(insights.atRiskOrders[0].orderId, 'overdue-1');
    assert.equal(insights.atRiskOrders[0].elapsedSlaPercent, 100);
    assert.equal(insights.atRiskOrders[0].canEstimateRoute, false);
    assert.match(insights.atRiskOrders[0].riskFactors[1], /GPS shipper/);
    assert.deepEqual(insights.hotspots[0], {
        area: 'District 1, Ho Chi Minh City',
        openOrders: 2,
        overdueOrders: 1,
        atRiskOrders: 1,
        riskRatePercent: 100
    });
    assert.equal(insights.hotspots.some((hotspot) => hotspot.area.includes('District 3')), true);
    assert.equal(insights.busiestAreas[0].area, 'District 1, Ho Chi Minh City');
    assert.equal(getOrderSlaInsights([{
        orderId: 'eta-ready',
        status: 'Đang giao',
        createdAt: '2026-03-02T00:00:00.000Z',
        recipient: { address: '3 Central Rd, District 3, Ho Chi Minh City' },
        shipperLocation: {
            latitude: 10.77,
            longitude: 106.7,
            updatedAt: '2026-03-02T23:55:00.000Z'
        }
    }], { now }).analyzedOrders[0].canEstimateRoute, true);
    assert.equal(insights.shipperPerformance.find((shipper) => shipper.shipperId === '8').deliveredOnTimeRatePercent, 100);

    const areaAnswer = buildAdminCopilotDataAnswer('Khu vực nào có nhiều đơn cần xử lý nhất?', insights);
    assert.equal(areaAnswer.intent, 'hotspots');
    assert.match(areaAnswer.answer, /District 1/);
    assert.equal(areaAnswer.evidence[0].value, '2 đơn mở · 1 trễ · 1 nguy cơ');

    const riskAnswer = buildAdminCopilotDataAnswer('Đơn nào có nguy cơ giao trễ cao nhất?', insights);
    assert.equal(riskAnswer.intent, 'delivery_risk');
    assert.match(riskAnswer.answer, /không phải xác suất ML/);

    const shipperAnswer = buildAdminCopilotDataAnswer('Hiệu suất shipper nào tốt nhất?', insights);
    assert.equal(shipperAnswer.intent, 'shipper_performance');
    assert.match(shipperAnswer.answer, /Shipper #8 đạt 100% đúng hạn/);

    assert.equal(buildAdminCopilotDataAnswer('Xin chào, bạn làm được gì?', insights), null);
});

test('location freshness rejects stale, future, and invalid timestamps', () => {
    const now = Date.parse('2026-06-01T12:00:00.000Z');
    assert.equal(isLocationFresh('2026-06-01T11:55:00.000Z', now), true);
    assert.equal(isLocationFresh('2026-06-01T11:40:00.000Z', now), false);
    assert.equal(isLocationFresh('2026-06-01T12:01:00.000Z', now), false);
    assert.equal(isLocationFresh('not-a-date', now), false);
});

test('route options sort by duration and mark the quickest route as recommended', () => {
    const routes = [
        { distanceMeters: 4200, durationSeconds: 900, polylines: ['slow-route'] },
        { distanceMeters: 5000, durationSeconds: 600, polylines: ['fast-route'] },
        { distanceMeters: 3000, durationSeconds: 300, polylines: [] }
    ];

    assert.deepEqual(
        buildRouteOptions(routes, Date.parse('2026-06-01T12:00:00.000Z')).map((route) => ({
            id: route.id,
            durationSeconds: route.durationSeconds,
            polylines: route.polylines,
            recommended: route.recommended
        })),
        [
            { id: 2, durationSeconds: 600, polylines: ['fast-route'], recommended: true },
            { id: 1, durationSeconds: 900, polylines: ['slow-route'], recommended: false }
        ]
    );
});

test('customer delivery estimates request and return real route polylines', async () => {
    const originalFetch = global.fetch;
    const requestedUrls = [];

    global.fetch = async (input) => {
        const url = new URL(input);
        requestedUrls.push(url);

        if (url.hostname === 'nominatim.openstreetmap.org') {
            return {
                ok: true,
                json: async () => [{
                    lat: '10.2',
                    lon: '106.3',
                    display_name: 'Receiver address',
                    address: { city: 'Ho Chi Minh City', country: 'Vietnam' }
                }]
            };
        }

        return {
            ok: true,
            json: async () => ({
                code: 'Ok',
                routes: [{
                    distance: 2400,
                    duration: 420,
                    geometry: {
                        coordinates: [[106.2, 10.1], [106.3, 10.2]]
                    }
                }]
            })
        };
    };

    try {
        const estimate = await getDeliveryEstimate({
            order: {
                recipient: { address: 'Receiver address' },
                shipperLocation: {
                    latitude: 10.1,
                    longitude: 106.2,
                    updatedAt: '2026-06-01T11:55:00.000Z'
                }
            },
            now: Date.parse('2026-06-01T12:00:00.000Z')
        });

        const routeRequest = requestedUrls.find((url) => url.hostname === 'router.project-osrm.org');
        assert.equal(routeRequest.searchParams.get('geometries'), 'geojson');
        assert.deepEqual(
            estimate.routes[0].polylines,
            [encodeFlexiblePolyline([[106.2, 10.1], [106.3, 10.2]])]
        );
        assert.equal(estimate.routes[0].recommended, true);
    } finally {
        global.fetch = originalFetch;
    }
});

test('recipient coordinates saved on an order are preferred over address geocoding', async () => {
    const originalFetch = global.fetch;
    let fetchCalled = false;
    global.fetch = async () => {
        fetchCalled = true;
        throw new Error('Saved recipient coordinates should avoid geocoding');
    };

    try {
        const destination = await resolveRecipientCoordinates({
            address: '',
            latitude: '10.2',
            longitude: '106.3'
        });

        assert.deepEqual(destination, { latitude: 10.2, longitude: 106.3 });
        assert.equal(fetchCalled, false);
    } finally {
        global.fetch = originalFetch;
    }
});

test('shipper map coordinates reject invalid ranges and accept zero', () => {
    assert.deepEqual(parseMapCoordinates('0', '0'), { latitude: 0, longitude: 0 });
    assert.throws(() => parseMapCoordinates('', '10'), /Tọa độ không hợp lệ/);
    assert.throws(() => parseMapCoordinates('91', '10'), /Tọa độ không hợp lệ/);
    assert.throws(() => parseMapCoordinates('10', '-181'), /Tọa độ không hợp lệ/);
});

test('delivery OTP is order-bound, six digits, and compared without accepting malformed input', () => {
    const firstOtp = createDeliveryOtp('order-1', '2026-01-01T10:00:00Z', 'test-delivery-secret');
    const sameOtp = createDeliveryOtp('order-1', '2026-01-01T10:00:00Z', 'test-delivery-secret');
    const otherOrderOtp = createDeliveryOtp('order-2', '2026-01-01T10:00:00Z', 'test-delivery-secret');

    assert.match(firstOtp, /^\d{6}$/);
    assert.equal(sameOtp, firstOtp);
    assert.notEqual(otherOrderOtp, firstOtp);
    assert.equal(matchesDeliveryOtp(firstOtp, sameOtp), true);
    assert.equal(matchesDeliveryOtp('123', sameOtp), false);
    assert.equal(matchesDeliveryOtp('abcdef', sameOtp), false);
    assert.equal(matchesDeliveryOtp(null, sameOtp), false);
    assert.equal(getCustomerDeliveryOtp('order-1', { status: 'Đã xác nhận' }, 'test-delivery-secret'), null);
    assert.equal(getCustomerDeliveryOtp('order-1', {
        shipperId: '4',
        status: 'Đã giao',
        createdAt: '2026-01-01T10:00:00Z'
    }, 'test-delivery-secret'), null);
    assert.equal(getCustomerDeliveryOtp('order-1', {
        shipperId: '4',
        status: 'Đang giao',
        createdAt: '2026-01-01T10:00:00Z'
    }, 'test-delivery-secret'), firstOtp);
});

test('delivery geofence distance and route recommendations prioritize active SLA risk', () => {
    const origin = { latitude: 10, longitude: 106 };
    const closePoint = { latitude: 10.001, longitude: 106 };
    assert.ok(getDistanceMeters(origin, closePoint) > 100 && getDistanceMeters(origin, closePoint) < 120);

    const recommended = recommendRouteStops(origin, [
        { orderId: 'near', status: 'Đã xác nhận', riskLevel: 'on_track', location: closePoint },
        { orderId: 'late', status: 'Đã xác nhận', riskLevel: 'overdue', location: { latitude: 10.02, longitude: 106 } },
        { orderId: 'active', status: 'Đang giao', riskLevel: 'on_track', location: { latitude: 10.01, longitude: 106 } }
    ]);

    assert.deepEqual(recommended.map((stop) => stop.orderId), ['active', 'late', 'near']);
    assert.match(recommended[1].recommendationReason, /quá hạn SLA/i);
});

test('delivery OTP limits failed attempts and starts a fresh window after lockout expires', () => {
    let state = null;
    const start = 1_800_000_000_000;
    for (let attempt = 0; attempt < 5; attempt += 1) {
        state = recordDeliveryOtpFailure(state, start + attempt);
    }

    assert.equal(state.attempts, 5);
    assert.ok(state.lockedUntil > start + 4);
    assert.equal(recordDeliveryOtpFailure(state, start + 5), state);

    const afterLockout = recordDeliveryOtpFailure(state, state.lockedUntil + 1);
    assert.equal(afterLockout.attempts, 1);
    assert.equal(afterLockout.lockedUntil, 0);
});

test('manual route ordering must contain every unique route stop', () => {
    const stops = [
        { orderId: '1', location: { latitude: 10, longitude: 106 } },
        { orderId: '2', location: { latitude: 10.1, longitude: 106.1 } }
    ];

    assert.deepEqual(orderRouteStops(stops, ['2', '1']).map((stop) => stop.orderId), ['2', '1']);
    assert.throws(
        () => orderRouteStops(stops, ['2', '2']),
        { code: 'STALE_ROUTE_ORDER' }
    );
});

test('route planning keeps every stop and omits ETA after an unavailable leg', async () => {
    const originalConsoleWarn = console.warn;
    const directionsCalls = [];
    const orderedStops = [
        { orderId: '1', location: { latitude: 10.1, longitude: 106.1 } },
        { orderId: '2', location: { latitude: 10.2, longitude: 106.2 } },
        { orderId: '3', location: { latitude: 10.3, longitude: 106.3 } }
    ];

    try {
        console.warn = () => {};
        const result = await calculateRouteLegs(
            { latitude: 10, longitude: 106 },
            orderedStops,
            async (...coordinates) => {
                directionsCalls.push(coordinates);
                if (directionsCalls.length === 2) {
                    throw Object.assign(new Error('No route'), { code: 'ROUTE_NOT_FOUND' });
                }
                return {
                    routes: [{
                        recommended: true,
                        distanceMeters: 1200,
                        durationSeconds: 300,
                        polylines: ['encoded-route']
                    }]
                };
            },
            Date.parse('2026-12-15T00:00:00.000Z')
        );

        assert.equal(result.routeStatus, 'partial');
        assert.equal(result.stops.length, 3);
        assert.equal(result.stops[0].routeAvailable, true);
        assert.equal(result.stops[0].distanceFromPreviousMeters, 1200);
        assert.equal(result.stops[1].estimatedArrival, null);
        assert.equal(result.stops[2].estimatedArrival, null);
        assert.equal(result.stops[1].routeAvailable, false);
        assert.equal(result.segments.length, 1);
        assert.equal(directionsCalls.length, 2);
    } finally {
        console.warn = originalConsoleWarn;
    }
});

test('API telemetry reports a bounded rolling request window and runtime memory', () => {
    const telemetry = createApiTelemetry({
        uptime: () => 123.8,
        memoryUsage: () => ({ rss: 900, heapUsed: 400, heapTotal: 700 })
    });
    const now = 1_800_000_000_000;

    telemetry.recordRequest({ statusCode: 200, durationMs: 40 }, now);
    telemetry.recordRequest({ statusCode: 429, durationMs: 120 }, now + 1000);
    telemetry.recordRequest({ statusCode: 503, durationMs: 900 }, now + 2000);

    const current = telemetry.getSnapshot(now + 2000);
    assert.equal(current.scope, 'single_process');
    assert.equal(current.windowSeconds, 300);
    assert.equal(current.requests, 3);
    assert.equal(current.clientErrors, 1);
    assert.equal(current.serverErrors, 1);
    assert.equal(current.p95LatencyUpperBoundMs, 1500);
    assert.equal(current.uptimeSeconds, 123);
    assert.deepEqual(current.memory, {
        rssBytes: 900,
        heapUsedBytes: 400,
        heapTotalBytes: 700
    });

    const expired = telemetry.getSnapshot(now + 302_000);
    assert.equal(expired.requests, 0);
    assert.equal(expired.p95LatencyUpperBoundMs, null);
});

test('API telemetry marks P95 values beyond the highest latency bucket', () => {
    const telemetry = createApiTelemetry({
        uptime: () => 1,
        memoryUsage: () => ({ rss: 1, heapUsed: 1, heapTotal: 1 })
    });

    telemetry.recordRequest({ statusCode: 200, durationMs: 3500 }, 1_800_000_000_000);
    const snapshot = telemetry.getSnapshot(1_800_000_000_000);

    assert.equal(snapshot.p95LatencyAbove3Seconds, true);
    assert.equal(snapshot.p95LatencyUpperBoundMs, null);
});

test('shipper map routes retain real polylines and recommend the quickest valid route', () => {
    const routes = buildShipperRouteOptions([
        {
            distance: 4200,
            duration: 900,
            geometry: { coordinates: [[106.2, 10.1], [106.3, 10.2]] }
        },
        {
            distance: 5000,
            duration: 600,
            geometry: { coordinates: [[106.4, 10.3], [106.5, 10.4]] }
        },
        {
            distance: 0,
            duration: 0,
            geometry: { coordinates: [[106.6, 10.5], [106.7, 10.6]] }
        }
    ]);

    assert.deepEqual(
        routes.map(({ distanceMeters, durationSeconds, polylines, recommended }) => ({
            distanceMeters,
            durationSeconds,
            polylines,
            recommended
        })),
        [
            {
                distanceMeters: 5000,
                durationSeconds: 600,
                polylines: [encodeFlexiblePolyline([[106.4, 10.3], [106.5, 10.4]])],
                recommended: true
            },
            {
                distanceMeters: 4200,
                durationSeconds: 900,
                polylines: [encodeFlexiblePolyline([[106.2, 10.1], [106.3, 10.2]])],
                recommended: false
            }
        ]
    );
});

test('shipper geocoding uses OpenStreetMap and returns Vietnamese address fields', async () => {
    const originalFetch = global.fetch;
    const requestedUrls = [];
    global.fetch = async (input, options) => {
        const url = new URL(input);
        requestedUrls.push({ url, options });
        return {
            ok: true,
            status: 200,
            json: async () => url.pathname.endsWith('/search')
                ? [{
                    lat: '10.1',
                    lon: '106.2',
                    display_name: 'Test address, Ho Chi Minh City, Vietnam',
                    address: { city: 'Ho Chi Minh City', country: 'Vietnam', postcode: '700000' }
                }]
                : {
                    lat: '10.1',
                    lon: '106.2',
                    display_name: 'Current location, Ho Chi Minh City, Vietnam',
                    address: { city: 'Ho Chi Minh City', country: 'Vietnam', postcode: '700000' }
                }
        };
    };

    try {
        const address = await geocodeShipperAddress('Unique test address for geocoding');
        const currentLocation = await reverseGeocodeShipperLocation('10.1', '106.2');

        assert.equal(address.lat, 10.1);
        assert.equal(address.long, 106.2);
        assert.equal(address.city, 'Ho Chi Minh City');
        assert.equal(address.postalCode, '700000');
        assert.match(currentLocation.address, /Current location/);
        assert.deepEqual(
            requestedUrls.map(({ url }) => url.pathname),
            ['/search', '/reverse']
        );
        assert.equal(requestedUrls[0].url.searchParams.get('format'), 'jsonv2');
        assert.equal(requestedUrls[0].url.searchParams.get('accept-language'), 'vi');
        assert.equal(requestedUrls[0].url.searchParams.get('countrycodes'), 'vn');
        assert.match(requestedUrls[0].options.headers['User-Agent'], /^SFlashDelivery\/1\.0/);
    } finally {
        global.fetch = originalFetch;
    }
});

test('address geocoding reports not found without sending the address to another provider', async () => {
    const originalFetch = global.fetch;
    const requestedHosts = [];

    global.fetch = async (input) => {
        const url = new URL(input);
        requestedHosts.push(url.hostname);
        return { ok: true, json: async () => [] };
    };

    try {
        await assert.rejects(
            geocodeShipperAddress('Nominatim only geocoding test'),
            (error) => error.code === 'LOCATION_NOT_FOUND'
        );
        assert.deepEqual(requestedHosts, ['nominatim.openstreetmap.org']);
    } finally {
        global.fetch = originalFetch;
    }
});

test('reverse geocoding does not send coordinates to another provider when unresolved', async () => {
    const originalFetch = global.fetch;
    const requestedHosts = [];

    global.fetch = async (input) => {
        const url = new URL(input);
        requestedHosts.push(url.hostname);
        return { ok: true, json: async () => ({ error: 'Unable to geocode' }) };
    };

    try {
        await assert.rejects(
            reverseGeocodeShipperLocation('10.7', '106.7'),
            (error) => error.code === 'LOCATION_NOT_FOUND'
        );
        assert.deepEqual(requestedHosts, ['nominatim.openstreetmap.org']);
    } finally {
        global.fetch = originalFetch;
    }
});

test('shipper directions request OSRM routes and never fabricate a route on provider failure', async () => {
    const originalFetch = global.fetch;
    const requestedUrl = {};

    global.fetch = async (input) => {
        requestedUrl.value = new URL(input);
        return {
            ok: true,
            json: async () => ({
                code: 'Ok',
                routes: [{
                    distance: 2400,
                    duration: 420,
                    geometry: {
                        coordinates: [[106.2, 10.1], [106.3, 10.2]]
                    }
                }]
            })
        };
    };

    try {
        const result = await getShipperDirections('10.1', '106.2', '10.2', '106.3');
        assert.equal(requestedUrl.value.hostname, 'router.project-osrm.org');
        assert.equal(
            requestedUrl.value.pathname,
            '/route/v1/driving/106.2,10.1;106.3,10.2'
        );
        assert.equal(requestedUrl.value.searchParams.get('geometries'), 'geojson');
        assert.equal(requestedUrl.value.searchParams.get('radiuses'), '100;100');
        assert.match(result.routes[0].polylines[0], /^BF/);
        assert.equal(result.routes[0].recommended, true);

        global.fetch = async () => ({
            ok: true,
            json: async () => ({ code: 'NoRoute', routes: [] })
        });
        await assert.rejects(
            getShipperDirections('10.1', '106.2', '10.2', '106.3'),
            { code: 'ROUTE_NOT_FOUND' }
        );
    } finally {
        global.fetch = originalFetch;
    }
});

test('shipper directions try the alternate OSRM provider when the first reports NoRoute', async () => {
    const originalFetch = global.fetch;
    const requestedUrls = [];

    global.fetch = async (input) => {
        const url = new URL(input);
        requestedUrls.push(url);
        if (requestedUrls.length === 1) {
            return { ok: true, json: async () => ({ code: 'NoRoute', routes: [] }) };
        }
        return {
            ok: true,
            json: async () => ({
                code: 'Ok',
                routes: [{
                    distance: 1800,
                    duration: 360,
                    geometry: { coordinates: [[106.2, 10.1], [106.3, 10.2]] }
                }]
            })
        };
    };

    try {
        const result = await getShipperDirections('10.1', '106.2', '10.2', '106.3');
        assert.deepEqual(requestedUrls.map((url) => url.hostname), [
            'router.project-osrm.org',
            'routing.openstreetmap.de'
        ]);
        assert.equal(result.routes[0].distanceMeters, 1800);
    } finally {
        global.fetch = originalFetch;
    }
});

test('shipper directions try the alternate OSRM provider after rate limiting', async () => {
    const originalFetch = global.fetch;
    const originalConsoleWarn = console.warn;
    const requestedHosts = [];

    global.fetch = async (input) => {
        const url = new URL(input);
        requestedHosts.push(url.hostname);
        if (requestedHosts.length === 1) {
            return { ok: false, status: 429 };
        }
        return {
            ok: true,
            json: async () => ({
                code: 'Ok',
                routes: [{
                    distance: 1800,
                    duration: 360,
                    geometry: { coordinates: [[106.2, 10.1], [106.3, 10.2]] }
                }]
            })
        };
    };

    try {
        console.warn = () => {};
        const result = await getShipperDirections('10.1', '106.2', '10.2', '106.3');
        assert.deepEqual(requestedHosts, [
            'router.project-osrm.org',
            'routing.openstreetmap.de'
        ]);
        assert.equal(result.routes[0].distanceMeters, 1800);
    } finally {
        console.warn = originalConsoleWarn;
        global.fetch = originalFetch;
    }
});

test('shipper directions fall back to another OSRM provider after a network failure', async () => {
    const originalFetch = global.fetch;
    const originalConsoleWarn = console.warn;
    const requestedUrls = [];

    global.fetch = async (input) => {
        const url = new URL(input);
        requestedUrls.push(url);
        if (requestedUrls.length === 1) {
            throw new TypeError('network unavailable');
        }
        return {
            ok: true,
            json: async () => ({
                code: 'Ok',
                routes: [{
                    distance: 2400,
                    duration: 420,
                    geometry: {
                        coordinates: [[106.2, 10.1], [106.3, 10.2]]
                    }
                }]
            })
        };
    };

    try {
        console.warn = () => {};
        const result = await getShipperDirections('10.1', '106.2', '10.2', '106.3');
        assert.deepEqual(
            requestedUrls.map((url) => url.hostname),
            ['router.project-osrm.org', 'routing.openstreetmap.de']
        );
        assert.equal(requestedUrls[1].pathname.startsWith('/routed-car/route/v1/driving/'), true);
        assert.equal(result.routes[0].recommended, true);
    } finally {
        global.fetch = originalFetch;
        console.warn = originalConsoleWarn;
    }
});
