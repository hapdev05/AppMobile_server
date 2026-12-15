import express from 'express';
import { getAllUsers, updateUserRole, deleteUser, getAllOrders, approveOrder, cancelOrder, assignShipper } from '../../controllers/admin/adminController.js';
import { getDashboardStats } from '../../controllers/admin/adminDashboardController.js';
import { askAdminCopilot, getSlaDashboard } from '../../controllers/admin/adminInsightsController.js';
import { getAdminOrderDeliveryEstimate } from '../../controllers/admin/adminDeliveryEstimateController.js';
import { getApiTelemetry } from '../../controllers/admin/adminTelemetryController.js';
import { getAdminOrderReviews } from '../../controllers/admin/adminReviewController.js';
import { registerPushToken, deletePushToken } from '../../controllers/user/pushTokenController.js';

import { checkAdmin } from '../../middleware/authMiddleware.js';

const routerAdmin = express.Router();

// Admin routes
routerAdmin.put('/push-token', checkAdmin, registerPushToken);
routerAdmin.delete('/push-token', checkAdmin, deletePushToken);
routerAdmin.get('/users', checkAdmin, getAllUsers);
routerAdmin.put('/user/role', checkAdmin, updateUserRole);
routerAdmin.delete('/user', checkAdmin, deleteUser);

// Order management routes
routerAdmin.get('/orders', checkAdmin, getAllOrders);
routerAdmin.get('/reviews', checkAdmin, getAdminOrderReviews);
routerAdmin.get('/orders/:orderId/estimate', checkAdmin, getAdminOrderDeliveryEstimate);
routerAdmin.put('/order/:orderId/status', checkAdmin, approveOrder);
routerAdmin.post('/orders/:orderId/cancel', checkAdmin, cancelOrder);
routerAdmin.put('/order/:orderId/assign', checkAdmin, assignShipper);

// Dashboard routes
routerAdmin.get('/dashboard/stats', checkAdmin, getDashboardStats);
routerAdmin.get('/operations/telemetry', checkAdmin, getApiTelemetry);
routerAdmin.get('/insights/sla', checkAdmin, getSlaDashboard);
routerAdmin.post('/copilot/query', checkAdmin, askAdminCopilot);

export default routerAdmin;