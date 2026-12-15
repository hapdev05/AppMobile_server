import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DELIVERY_FAILURE_REASONS,
    acquireDeliveryFailureLock,
    commitDeliveryFailureTransaction,
    isDeliveryFailureLockActive,
    releaseDeliveryFailureLock,
    validateDeliveryFailure
} from '../src/services/deliveryFailureService.js';
import {
    summarizeOrderReviews,
    validateOrderReview
} from '../src/services/orderReviewService.js';
import { getOrderStatusCategory } from '../src/utils/orderStatus.js';

test('delivery failure reports accept only known reasons and bounded notes', () => {
    assert.deepEqual(
        validateDeliveryFailure({
            reason: 'recipient_unavailable',
            note: '  Không nghe máy  '
        }),
        {
            reason: 'recipient_unavailable',
            reasonLabel: DELIVERY_FAILURE_REASONS.recipient_unavailable,
            note: 'Không nghe máy'
        }
    );
    assert.throws(
        () => validateDeliveryFailure({ reason: 'unknown' }),
        { code: 'INVALID_DELIVERY_FAILURE_REASON' }
    );
    assert.throws(
        () => validateDeliveryFailure({ reason: 'other', note: 'x'.repeat(501) }),
        { code: 'INVALID_DELIVERY_FAILURE_NOTE' }
    );
});

test('delivery failure lock prevents concurrent location/status writes and releases by token', async () => {
    let currentLock = null;
    const lockRef = {
        transaction: async (update) => {
            const nextLock = update(currentLock);
            if (nextLock === undefined) return { committed: false };
            currentLock = nextLock;
            return { committed: true };
        }
    };

    const firstLock = await acquireDeliveryFailureLock(lockRef, {
        shipperId: 12,
        token: 'failure-1',
        now: 1000
    });
    const concurrentLock = await acquireDeliveryFailureLock(lockRef, {
        shipperId: 13,
        token: 'failure-2',
        now: 1001
    });

    assert.equal(isDeliveryFailureLockActive(currentLock, 1002), true);
    assert.equal(firstLock.token, 'failure-1');
    assert.equal(concurrentLock, null);
    await releaseDeliveryFailureLock(lockRef, 'failure-2');
    assert.equal(currentLock.token, 'failure-1');
    await releaseDeliveryFailureLock(lockRef, 'failure-1');
    assert.equal(currentLock, null);
});

test('delivery failure retries when the assigned shipping order changes during location updates', async () => {
    let order = { status: 'Đang giao', shipperId: 12 };
    let attempts = 0;
    const orderRef = {
        transaction: async (update) => {
            attempts += 1;
            if (attempts === 1) {
                order = { ...order, shipperLocation: { updatedAt: Date.now() } };
                return { committed: false };
            }

            const updatedOrder = update(order);
            if (!updatedOrder) return { committed: false };
            order = updatedOrder;
            return { committed: true, snapshot: { val: () => order } };
        },
        once: async () => ({ val: () => order })
    };

    const result = await commitDeliveryFailureTransaction({
        orderRef,
        shipperId: 12,
        failureId: 'failure-1',
        failure: { reason: 'recipient_unavailable' },
        failedAt: 123
    });

    assert.equal(result.outcome, 'committed');
    assert.equal(attempts, 2);
    assert.equal(order.status, 'Giao thất bại');
    assert.equal(order.deliveryFailures['failure-1'].reason, 'recipient_unavailable');
});

test('delivery failure does not retry if the latest order is no longer shipping', async () => {
    let order = { status: 'Đã giao', shipperId: 12 };
    let attempts = 0;
    const orderRef = {
        transaction: async () => {
            attempts += 1;
            return { committed: false };
        },
        once: async () => ({ val: () => order })
    };

    const result = await commitDeliveryFailureTransaction({
        orderRef,
        shipperId: 12,
        failureId: 'failure-2',
        failure: { reason: 'recipient_unavailable' },
        failedAt: 123
    });

    assert.deepEqual(result, { outcome: 'status_changed', latestStatus: 'Đã giao' });
    assert.equal(attempts, 1);
});

test('order reviews validate rating and comment before storage', () => {
    assert.deepEqual(
        validateOrderReview({ rating: 4, comment: '  Giao hàng tốt  ' }),
        { rating: 4, comment: 'Giao hàng tốt' }
    );
    assert.throws(
        () => validateOrderReview({ rating: 6 }),
        { code: 'INVALID_REVIEW_RATING' }
    );
    assert.throws(
        () => validateOrderReview({ rating: 5, comment: 'x'.repeat(1001) }),
        { code: 'INVALID_REVIEW_COMMENT' }
    );
});

test('admin review summary returns average rating and negative feedback separately', () => {
    const summary = summarizeOrderReviews([
        {
            orderId: '1',
            username: 'Customer A',
            review: { rating: 1, comment: 'Chưa nhận được hàng', createdAt: '2026-01-02T00:00:00Z' }
        },
        {
            orderId: '2',
            username: 'Customer B',
            review: { rating: 5, comment: '', createdAt: '2026-01-01T00:00:00Z' }
        },
        { orderId: '3' }
    ]);

    assert.equal(summary.totalReviews, 2);
    assert.equal(summary.averageRating, 3);
    assert.equal(summary.negativeReviewCount, 1);
    assert.equal(summary.negativeReviews[0].orderId, '1');
});

test('delivery failure remains distinct from in-progress delivery', () => {
    assert.equal(getOrderStatusCategory('Giao thất bại'), 'failed');
    assert.equal(getOrderStatusCategory('Đang giao'), 'shipping');
});
