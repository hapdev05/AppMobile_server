import { db } from '../../config/firebase.js';
import { getDeliveryEstimate, isLocationFresh } from '../../services/deliveryEstimateService.js';
import { isOrderOwnedByCustomer } from '../../utils/customerOrderAccess.js';
import { getOrderStatusCategory } from '../../utils/orderStatus.js';
import { getSavedRecipientCoordinates } from '../../utils/recipientLocation.js';

const getOrderDeliveryEstimate = async (req, res) => {
    try {
        const orderRef = db.ref(`orders/${req.params.orderId}`);
        const snapshot = await orderRef.once('value');
        const order = snapshot.val();

        if (!order) {
            return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
        }

        if (!isOrderOwnedByCustomer(order, req.user)) {
            return res.status(403).json({ error: 'Bạn không có quyền xem đơn hàng này' });
        }

        if (getOrderStatusCategory(order.status) !== 'shipping') {
            return res.status(409).json({
                error: 'Đơn hàng chưa ở trạng thái đang giao'
            });
        }

        const hasRecipientDestination = getSavedRecipientCoordinates(order.recipient) ||
            (typeof order.recipient?.address === 'string' && order.recipient.address.trim());
        if (!hasRecipientDestination || !order.shipperLocation?.updatedAt ||
            !isLocationFresh(order.shipperLocation.updatedAt)) {
            return res.status(409).json({
                error: hasRecipientDestination
                    ? 'Chưa có vị trí shipper mới để ước tính thời gian giao'
                    : 'Đơn hàng chưa có địa chỉ hoặc tọa độ người nhận'
            });
        }

        const estimate = await getDeliveryEstimate({ order });
        return res.status(200).json(estimate);
    } catch (error) {
        if (error.code === 'DESTINATION_NOT_FOUND') {
            return res.status(422).json({
                error: 'Không xác định được vị trí từ địa chỉ người nhận'
            });
        }
        if (error.code === 'SHIPPER_LOCATION_MISSING') {
            return res.status(409).json({
                error: 'Chưa có vị trí shipper để ước tính thời gian giao'
            });
        }
        if (error.code === 'MAP_PROVIDER_RATE_LIMITED') {
            return res.status(429).json({
                error: 'Dịch vụ bản đồ đang giới hạn yêu cầu. Vui lòng thử lại sau',
                code: error.code
            });
        }

        console.error('Delivery estimate request failed:', {
            orderId: String(req.params.orderId),
            code: error.code || 'DELIVERY_ESTIMATE_FAILED',
            errorName: error instanceof Error ? error.name : 'UnknownError'
        });
        if (error.code === 'ROUTE_NOT_FOUND') {
            return res.status(422).json({
                error: 'Không tìm thấy tuyến đường từ vị trí hiện tại. Kiểm tra GPS shipper và địa chỉ nhận.',
                code: error.code
            });
        }
        if (error.code === 'MAP_PROVIDER_UNAVAILABLE') {
            return res.status(503).json({
                error: 'Dịch vụ tính tuyến đường đang tạm thời không phản hồi. Vui lòng thử lại sau.',
                code: error.code
            });
        }
        return res.status(502).json({
            error: 'Dịch vụ bản đồ chưa trả được tuyến đường hợp lệ. Vui lòng thử lại sau.',
            code: error.code || 'DELIVERY_ESTIMATE_FAILED'
        });
    }
};

export { getOrderDeliveryEstimate };
