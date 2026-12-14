import { db } from '../../config/firebase.js';
import { geocodeShipperAddress } from '../../services/shipperMapService.js';
import { getCustomerDeliveryOtp } from '../../services/deliveryOtpService.js';
import { getOrdersForCustomer, isOrderOwnedByCustomer } from '../../utils/customerOrderAccess.js';
import { getSavedRecipientCoordinates } from '../../utils/recipientLocation.js';

// Lấy danh sách đơn hàng của khách hàng
const getCustomerOrders = async (req, res) => {
    try {
        // Lấy tất cả đơn hàng
        const ordersRef = db.ref('orders');
        const snapshot = await ordersRef.once('value');
        const orders = snapshot.val();

        const customerOrders = getOrdersForCustomer(orders, req.user);
            
        res.status(200).json(customerOrders);
    } catch (error) {
        console.error('Error getting customer orders:', error);
        res.status(500).json({
            error: error.message || 'Không thể lấy danh sách đơn hàng'
        });
    }
};

// Lấy chi tiết đơn hàng của khách hàng
const getCustomerOrderDetails = async (req, res) => {
    try {
        const { orderId } = req.params;

        // Lấy thông tin đơn hàng
        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();

        if (!orderData) {
            return res.status(404).json({
                error: 'Không tìm thấy đơn hàng'
            });
        }

        // Kiểm tra xem đơn hàng có thuộc về khách hàng này không
        if (!isOrderOwnedByCustomer(orderData, req.user)) {
            return res.status(403).json({
                error: 'Bạn không có quyền xem đơn hàng này'
            });
        }

        if (orderData.shipperId && !orderData.shipperContactResolved) {
            const usersSnapshot = await db.ref('users').once('value');
            const users = usersSnapshot.val() || {};
            const shipper = Object.values(users).find((user) =>
                user?.role === 'shipper' &&
                Number(user.idUser) === Number(orderData.shipperId)
            );
            const shipperContact = {
                shipperName: shipper?.userName || '',
                shipperPhone: shipper?.phone || '',
                shipperContactResolved: true
            };
            await orderRef.update(shipperContact);
            Object.assign(orderData, shipperContact);
        }

        const deliveryOtp = getCustomerDeliveryOtp(orderId, orderData);

        res.status(200).json({
            orderId,
            ...orderData,
            shipper: orderData.shipperId
                ? {
                    name: orderData.shipperName || '',
                    phone: orderData.shipperPhone || ''
                }
                : null,
            deliveryOtp
        });
    } catch (error) {
        console.error('Error getting customer order details:', error);
        res.status(500).json({
            error: error.message || 'Không thể lấy chi tiết đơn hàng'
        });
    }
};

const getCustomerOrderDestination = async (req, res) => {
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

        const savedCoordinates = getSavedRecipientCoordinates(order.recipient);
        if (!savedCoordinates &&
            (typeof order.recipient?.address !== 'string' || !order.recipient.address.trim())) {
            return res.status(422).json({ error: 'Đơn hàng chưa có địa chỉ người nhận' });
        }

        const destination = savedCoordinates
            ? {
                lat: savedCoordinates.latitude,
                long: savedCoordinates.longitude,
                address: order.recipient.address || '',
                city: '',
                country: 'Vietnam',
                postalCode: ''
            }
            : await geocodeShipperAddress(order.recipient.address);
        return res.status(200).json(destination);
    } catch (error) {
        console.error('Customer order destination request failed:', error.code || error.message);
        return res.status(error.statusCode || 502).json({
            error: error.message || 'Không thể xác định vị trí người nhận'
        });
    }
};

// Lấy vị trí shipper của đơn hàng
const getShipperLocation = async (req, res) => {
    try {
        const { orderId } = req.params;
        // Lấy thông tin đơn hàng
        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();
        if (!orderData) {
            return res.status(404).json({
                error: 'Không tìm thấy đơn hàng'
            });
        }

        if (!isOrderOwnedByCustomer(orderData, req.user)) {
            return res.status(403).json({
                error: 'Bạn không có quyền xem đơn hàng này'
            });
        }

        // Kiểm tra xem đơn hàng đã được phân công cho shipper chưa
        if (!orderData.shipperId) {
            return res.status(404).json({
                error: 'Đơn hàng chưa được phân công cho shipper'
            });
        }

        // Lấy ETag từ request header
        const clientETag = req.headers['if-none-match'];
        
        // Tạo ETag từ dữ liệu vị trí hiện tại
        const currentETag = orderData.shipperLocation ? 
            Buffer.from(JSON.stringify(orderData.shipperLocation)).toString('base64') : 
            'no-location';
        
        
        // So sánh ETag
        if (clientETag === currentETag) {
            return res.status(304).end();
        }

        // Kiểm tra xem có thông tin vị trí shipper không
        if (!orderData.shipperLocation ||
            orderData.shipperLocation.latitude === null ||
            orderData.shipperLocation.latitude === undefined ||
            orderData.shipperLocation.longitude === null ||
            orderData.shipperLocation.longitude === undefined) {
            res.setHeader('ETag', currentETag);
            return res.status(200).json({
                shipperLocation: null,
                message: 'Chưa có thông tin vị trí shipper'
            });
        }

        // Trả về vị trí mới với ETag
        res.setHeader('ETag', currentETag);
        res.status(200).json({
            shipperLocation: orderData.shipperLocation
        });
    } catch (error) {
        console.error('Error getting shipper location:', error);
        res.status(500).json({
            error: error.message || 'Không thể lấy vị trí shipper'
        });
    }
};

export {
    getCustomerOrders,
    getCustomerOrderDetails,
    getCustomerOrderDestination,
    getShipperLocation
};