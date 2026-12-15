import { getOrderStatusCategory } from '../utils/orderStatus.js';
import { isOrderAssignedToShipper } from '../utils/shipperOrderAccess.js';

const DELIVERY_FAILURE_LOCK_TTL_MS = 2 * 60 * 1000;

export const isDeliveryFailureLockActive = (lock, now = Date.now()) =>
    Boolean(lock && Number.isFinite(Number(lock.expiresAt)) && Number(lock.expiresAt) > now);

export const acquireDeliveryFailureLock = async (lockRef, { shipperId, token, now = Date.now() }) => {
    const lock = {
        shipperId,
        token,
        createdAt: now,
        expiresAt: now + DELIVERY_FAILURE_LOCK_TTL_MS
    };
    const transaction = await lockRef.transaction((currentLock) =>
        isDeliveryFailureLockActive(currentLock, now) ? undefined : lock
    );
    return transaction.committed ? lock : null;
};

export const releaseDeliveryFailureLock = async (lockRef, token) => {
    await lockRef.transaction((currentLock) =>
        currentLock?.token === token ? null : undefined
    );
};

export const DELIVERY_FAILURE_REASONS = Object.freeze({
    recipient_unavailable: 'Người nhận không liên lạc được',
    wrong_address: 'Sai hoặc thiếu địa chỉ',
    recipient_rescheduled: 'Người nhận hẹn giao lại',
    access_blocked: 'Không thể tiếp cận địa điểm',
    other: 'Lý do khác'
});

export const validateDeliveryFailure = ({ reason, note }) => {
    if (!Object.prototype.hasOwnProperty.call(DELIVERY_FAILURE_REASONS, reason)) {
        const error = new Error('Vui lòng chọn lý do giao thất bại hợp lệ');
        error.code = 'INVALID_DELIVERY_FAILURE_REASON';
        throw error;
    }

    if (note !== undefined && note !== null &&
        (typeof note !== 'string' || note.trim().length > 500)) {
        const error = new Error('Ghi chú không được vượt quá 500 ký tự');
        error.code = 'INVALID_DELIVERY_FAILURE_NOTE';
        throw error;
    }

    return {
        reason,
        reasonLabel: DELIVERY_FAILURE_REASONS[reason],
        note: typeof note === 'string' ? note.trim() : ''
    };
};

export const commitDeliveryFailureTransaction = async ({
    orderRef,
    shipperId,
    failureId,
    failure,
    failedAt,
    maxAttempts = 5
}) => {
    let transaction;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        transaction = await orderRef.transaction((currentOrder) => {
            if (
                !currentOrder ||
                getOrderStatusCategory(currentOrder.status) !== 'shipping' ||
                !isOrderAssignedToShipper(currentOrder, shipperId)
            ) {
                return undefined;
            }
            return {
                ...currentOrder,
                status: 'Giao thất bại',
                statusUpdatedAt: failedAt,
                latestDeliveryFailureId: failureId,
                deliveryFailures: {
                    ...(currentOrder.deliveryFailures || {}),
                    [failureId]: failure
                }
            };
        });

        if (transaction.committed) {
            return { outcome: 'committed', transaction };
        }

        const latestOrder = (await orderRef.once('value')).val();
        if (!latestOrder) return { outcome: 'not_found' };
        if (!isOrderAssignedToShipper(latestOrder, shipperId)) {
            return { outcome: 'reassigned' };
        }
        if (getOrderStatusCategory(latestOrder.status) !== 'shipping') {
            return { outcome: 'status_changed', latestStatus: latestOrder.status };
        }

        if (attempt < maxAttempts - 1) {
            await new Promise((resolve) => setTimeout(resolve, Math.min(100 * (2 ** attempt), 800)));
        }
    }

    return { outcome: 'conflict', transaction, attempts: maxAttempts };
};
