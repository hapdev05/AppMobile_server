import express from 'express';
import {
    getCustomerOrders,
    getCustomerOrderDetails,
    getCustomerOrderDestination,
    getShipperLocation
} from '../../controllers/customer/customerController.js';
import { askOrderAssistant } from '../../controllers/customer/customerAssistantController.js';
import { getOrderDeliveryEstimate } from '../../controllers/customer/deliveryEstimateController.js';
import { createOrderReview } from '../../controllers/customer/orderReviewController.js';
import { registerPushToken, deletePushToken } from '../../controllers/user/pushTokenController.js';
import {
    geocodeCustomerAddress,
    reverseGeocodeCustomerLocation
} from '../../controllers/customer/customerLocationController.js';
import { checkCustomer } from '../../middleware/customerMiddleware.js';

const router = express.Router();

// Lấy danh sách đơn hàng của khách hàng
router.get('/orders', checkCustomer, getCustomerOrders);
router.post('/assistant', checkCustomer, askOrderAssistant);
router.put('/push-token', checkCustomer, registerPushToken);
router.delete('/push-token', checkCustomer, deletePushToken);
router.get('/location/geocode', checkCustomer, geocodeCustomerAddress);
router.get('/location/reverse-geocode', checkCustomer, reverseGeocodeCustomerLocation);

// Lấy chi tiết đơn hàng của khách hàng
router.get('/orders/:orderId', checkCustomer, getCustomerOrderDetails);
router.get('/orders/:orderId/estimate', checkCustomer, getOrderDeliveryEstimate);
router.post('/orders/:orderId/review', checkCustomer, createOrderReview);
router.get('/orders/:orderId/destination', checkCustomer, getCustomerOrderDestination);

// Lấy vị trí shipper của đơn hàng
router.get('/orders/:orderId/shipper-location', checkCustomer, getShipperLocation);

export default router;