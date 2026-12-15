import express from 'express';
import { getAssignedOrders, getShipperRoutePlan, updateOrderStatus, reportDeliveryFailure, updateRecipientLocation, getOrderDetails, updateShipperLocation, updateShipperLocationPeriodic } from '../../controllers/shipper/shipperController.js';
import { geocodeAddress, reverseGeocodeLocation, getDirections } from '../../controllers/shipper/shipperMapController.js';
import { registerPushToken, deletePushToken } from '../../controllers/user/pushTokenController.js';
import { checkShipper } from '../../middleware/shipperMiddleware.js';

const router = express.Router();

router.put('/push-token', checkShipper, registerPushToken);
router.delete('/push-token', checkShipper, deletePushToken);

// Lấy danh sách đơn hàng được phân công
router.get('/orders', checkShipper, getAssignedOrders);
router.post('/route-plan', checkShipper, getShipperRoutePlan);

// Cập nhật trạng thái đơn hàng
router.put('/orders/:orderId/status', checkShipper, updateOrderStatus);
router.post('/orders/:orderId/delivery-failure', checkShipper, reportDeliveryFailure);
router.put('/orders/:orderId/recipient-location', checkShipper, updateRecipientLocation);

// Xem chi tiết đơn hàng
router.get('/orders/:orderId', checkShipper, getOrderDetails);

// Cập nhật vị trí shipper cho một đơn hàng cụ thể
router.put('/orders/:orderId/location', checkShipper, updateShipperLocation);

// Cập nhật vị trí shipper định kỳ (mỗi phút)
router.put('/location/current', checkShipper, updateShipperLocationPeriodic);

router.get('/map/geocode', checkShipper, geocodeAddress);
router.get('/map/reverse-geocode', checkShipper, reverseGeocodeLocation);
router.get('/map/directions', checkShipper, getDirections);

export default router;