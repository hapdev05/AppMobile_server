import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DELIVERY_FAILURE_REASONS,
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
