import { db } from '../config/firebase.js';
import { sendExpoPushNotifications } from './pushNotificationService.js';

const sendSafely = (task, event, orderId) => task.catch((error) => {
    console.error('Order push notification failed:', {
        event,
        orderId: String(orderId),
        code: error.code || 'PUSH_DELIVERY_FAILED',
        httpStatus: error.httpStatus,
        errorName: error instanceof Error ? error.name : 'UnknownError'
    });
});

export const notifyAdminsOfNewOrder = (order) => {
    const task = db.ref('users').once('value').then((snapshot) => {
        const users = snapshot.val() || {};
        const adminEmails = Object.values(users)
            .filter((user) => user?.role === 'admin' && typeof user.email === 'string')
            .map((user) => user.email);
        return sendExpoPushNotifications(adminEmails, {
            title: 'Đơn hàng mới',
            body: `Đơn #${order.orderId} vừa được tạo.`,
            data: { screen: 'Orders', orderId: String(order.orderId) }
        });
    });
    return sendSafely(task, 'new_order', order.orderId);
};

export const notifyCustomerOfOrderStatus = (order, status) => {
    const task = sendExpoPushNotifications(
        [order.customerEmail],
        {
            title: 'Cập nhật đơn hàng',
            body: `Đơn #${order.orderId}: ${status}.`,
            data: { screen: 'OrderDetailScreen', orderId: String(order.orderId) }
        }
    );
    return sendSafely(task, 'status_changed', order.orderId);
};

export const notifyCustomerOfNearArrival = (order) => {
    const task = sendExpoPushNotifications(
        [order.customerEmail],
        {
            title: 'Shipper sắp đến',
            body: `Shipper của đơn #${order.orderId} sắp đến địa chỉ giao hàng.`,
            data: { screen: 'OrderDetailScreen', orderId: String(order.orderId) }
        }
    );
    return sendSafely(task, 'near_arrival', order.orderId);
};

export const notifyShipperOfAssignment = (shipperId, orderId) => {
    const task = db.ref('users').once('value').then((snapshot) => {
        const users = snapshot.val() || {};
        const shipper = Object.values(users).find(
            (user) => user?.role === 'shipper' && Number(user.idUser) === Number(shipperId)
        );
        if (!shipper?.email) return { sent: 0 };

        return sendExpoPushNotifications([shipper.email], {
            title: 'Có đơn hàng mới',
            body: `Bạn được phân công đơn #${orderId}.`,
            data: { screen: 'ShipperDashboard', orderId: String(orderId) }
        });
    });
    return sendSafely(task, 'shipper_assigned', orderId);
};

export const notifyAdminsOfOrderStatus = (orderId, status) => {
    const task = db.ref('users').once('value').then((snapshot) => {
        const users = snapshot.val() || {};
        const adminEmails = Object.values(users)
            .filter((user) => user?.role === 'admin' && typeof user.email === 'string')
            .map((user) => user.email);
        return sendExpoPushNotifications(adminEmails, {
            title: 'Đơn hàng thay đổi trạng thái',
            body: `Đơn #${orderId}: ${status}.`,
            data: { screen: 'Orders', orderId: String(orderId) }
        });
    });
    return sendSafely(task, 'status_changed', orderId);
};
