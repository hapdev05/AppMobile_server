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
