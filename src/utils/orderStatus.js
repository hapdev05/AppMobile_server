const statusCategories = new Map([
    ['pending', 'pending'],
    ['chờ xác nhận', 'pending'],
    ['processing', 'pending'],
    ['đã xác nhận', 'pending'],
    ['shipping', 'shipping'],
    ['shipped', 'shipping'],
    ['delivering', 'shipping'],
    ['approved', 'shipping'],
    ['đang giao', 'shipping'],
    ['đang vận chuyển', 'shipping'],
    ['delivered', 'completed'],
    ['completed', 'completed'],
    ['đã giao', 'completed'],
    ['hoàn thành', 'completed'],
    ['delivery_failed', 'failed'],
    ['failed', 'failed'],
    ['giao thất bại', 'failed'],
    ['giao không thành công', 'failed'],
    ['cancelled', 'cancelled'],
    ['canceled', 'cancelled'],
    ['đã hủy', 'cancelled'],
    ['đã huỷ', 'cancelled']
]);

export const getOrderStatusCategory = (status) =>
    statusCategories.get(typeof status === 'string' ? status.trim().toLowerCase() : '') || 'unknown';
