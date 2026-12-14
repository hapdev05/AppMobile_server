import { getOrderStatusCategory } from './orderStatus.js';

const MAX_RELATED_ORDERS = 3;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const mentionsOrderId = (text, orderId) => {
    const id = String(orderId ?? '').trim();
    if (!id) return false;
    if (/^\d+$/.test(id)) {
        const numericId = new RegExp(`(?:#|mã\\s*(?:đơn)?\\s*|đơn\\s*(?:số)?\\s*)${id}(?=$|[^a-z0-9])`, 'i');
        return numericId.test(text);
    }
    const expression = new RegExp(`(^|[^a-z0-9])#?${escapeRegExp(id)}(?=$|[^a-z0-9])`, 'i');
    return expression.test(text);
};

const getRequestedStatusCategory = (text) => {
    if (/đang giao|đang vận chuyển|shipper/i.test(text)) return 'shipping';
    if (/đã giao|giao thành công|đã nhận|hoàn thành/i.test(text)) return 'completed';
    if (/chờ xác nhận|đã xác nhận|chưa xác nhận/i.test(text)) return 'pending';
    if (/đã hủy|đã huỷ|hủy|huỷ/i.test(text)) return 'cancelled';
    return null;
};

const getFirstOrderPhoto = (photos) => {
    if (!Array.isArray(photos)) return null;
    return photos.find((photo) => typeof photo === 'string' &&
        photo.trim() &&
        (/^https?:\/\//i.test(photo) ||
            (!/^[a-z][a-z0-9+.-]*:/i.test(photo) && !photo.startsWith('//')))) || null;
};

const toAssistantOrderCard = (order) => ({
    orderId: order.orderId,
    orderName: typeof order.orderName === 'string' && order.orderName.trim()
        ? order.orderName
        : 'Đơn hàng',
    status: typeof order.status === 'string' && order.status.trim()
        ? order.status
        : 'Chưa xác định',
    price: order.price !== null && order.price !== undefined && order.price !== '' &&
        Number.isFinite(Number(order.price)) ? Number(order.price) : null,
    createdAt: typeof order.createdAt === 'string' ? order.createdAt : null,
    imageUrl: getFirstOrderPhoto(order.packagePhotos)
});

export const buildAssistantOrderCards = (message, answer, orders) => {
    const text = `${message} ${answer}`;
    const referencedOrders = orders.filter((order) => mentionsOrderId(text, order.orderId));
    if (referencedOrders.length) {
        return referencedOrders.slice(0, MAX_RELATED_ORDERS).map(toAssistantOrderCard);
    }

    const requestedCategory = getRequestedStatusCategory(message);
    const matchingOrders = requestedCategory
        ? orders.filter((order) => getOrderStatusCategory(order.status) === requestedCategory)
        : null;
    if (matchingOrders) {
        return matchingOrders.slice(0, MAX_RELATED_ORDERS).map(toAssistantOrderCard);
    }

    if (!/đơn|mã đơn|trạng thái|gần nhất|mới nhất/i.test(message)) {
        return [];
    }

    const requestedMultiple = /các|những|tất cả|danh sách/i.test(message);
    return orders
        .slice(0, requestedMultiple ? MAX_RELATED_ORDERS : 1)
        .map(toAssistantOrderCard);
};
