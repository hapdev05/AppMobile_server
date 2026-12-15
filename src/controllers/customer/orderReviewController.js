import { db } from '../../config/firebase.js';
import { validateOrderReview } from '../../services/orderReviewService.js';
import { isOrderOwnedByCustomer } from '../../utils/customerOrderAccess.js';
import { getOrderStatusCategory } from '../../utils/orderStatus.js';

export const createOrderReview = async (req, res) => {
    try {
        const reviewDetails = validateOrderReview(req.body || {});
        const orderRef = db.ref(`orders/${req.params.orderId}`);
        const snapshot = await orderRef.once('value');
        const order = snapshot.val();

        if (!order) {
            return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
        }
        if (!isOrderOwnedByCustomer(order, req.user)) {
            return res.status(403).json({ error: 'Bạn không có quyền đánh giá đơn hàng này' });
        }
        if (getOrderStatusCategory(order.status) !== 'completed') {
            return res.status(409).json({ error: 'Chỉ có thể đánh giá đơn hàng đã giao' });
        }

        const review = {
            ...reviewDetails,
            customerId: req.user.idUser,
            customerName: order.username || '',
            createdAt: new Date().toISOString()
        };
        const result = await orderRef.child('review').transaction((currentReview) =>
            currentReview == null ? review : undefined
        );
        if (!result.committed) {
            return res.status(409).json({ error: 'Đơn hàng này đã được đánh giá' });
        }

        return res.status(201).json({ review });
    } catch (error) {
        const statusCode = error.code?.startsWith('INVALID_REVIEW_') ? 400 : 500;
        return res.status(statusCode).json({
            error: error.message || 'Không thể gửi đánh giá',
            code: error.code || 'ORDER_REVIEW_FAILED'
        });
    }
};
