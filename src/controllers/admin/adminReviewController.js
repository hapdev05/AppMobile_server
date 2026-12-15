import { db } from '../../config/firebase.js';
import { summarizeOrderReviews } from '../../services/orderReviewService.js';

export const getAdminOrderReviews = async (_req, res) => {
    try {
        const snapshot = await db.ref('orders').once('value');
        const orders = Object.entries(snapshot.val() || {}).map(([orderId, order]) => ({
            orderId,
            ...order
        }));
        return res.status(200).json(summarizeOrderReviews(orders));
    } catch (error) {
        console.error('Unable to load order reviews:', {
            code: error.code || 'ORDER_REVIEWS_LOAD_FAILED'
        });
        return res.status(500).json({ error: 'Không thể tải đánh giá đơn hàng' });
    }
};
