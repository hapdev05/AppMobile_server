import { db } from '../../config/firebase.js';
import { isOrderAssignedToShipper } from '../../utils/shipperOrderAccess.js';
import { getOrderStatusCategory } from '../../utils/orderStatus.js';
import { parseImageDataUrl } from '../../utils/imageDataUrl.js';
import {
    getDeliveryFailureUploadOptions,
    getDeliveryProofUploadOptions
} from '../../utils/orderPhotoStorage.js';
import { uploadCloudinaryImage } from '../../services/cloudinaryImageService.js';
import { getOrderSlaInsights } from '../../services/orderSlaService.js';
import { resolveRecipientCoordinates } from '../../services/deliveryEstimateService.js';
import {
    DELIVERY_PROOF_GEOFENCE_METERS,
    createDeliveryOtp,
    matchesDeliveryOtp,
    recordDeliveryOtpFailure
} from '../../services/deliveryOtpService.js';
import {
    getDistanceMeters,
    geocodeShipperAddress,
    getShipperDirections,
    parseMapCoordinates
} from '../../services/shipperMapService.js';
import {
    calculateRouteLegs,
    orderRouteStops,
    recommendRouteStops
} from '../../services/shipperRoutePlanService.js';
import { getSavedRecipientCoordinates } from '../../utils/recipientLocation.js';
import {
    notifyCustomerOfOrderStatus,
    notifyCustomerOfNearArrival,
    notifyAdminsOfOrderStatus
} from '../../services/orderNotificationService.js';
import {
    acquireDeliveryFailureLock,
    commitDeliveryFailureTransaction,
    isDeliveryFailureLockActive,
    releaseDeliveryFailureLock,
    validateDeliveryFailure
} from '../../services/deliveryFailureService.js';

const NEAR_ARRIVAL_DISTANCE_METERS = 500;

const isDeliveryFailureLocked = async (orderId) => {
    const snapshot = await db.ref(`deliveryFailureLocks/${orderId}`).once('value');
    return isDeliveryFailureLockActive(snapshot.val());
};

const isValidCoordinate = (value, min, max) => {
    if (value === null || value === undefined || value === '') {
        return false;
    }

    const coordinate = Number(value);
    return Number.isFinite(coordinate) && coordinate >= min && coordinate <= max;
};

const checkNearArrival = async (orderId, orderData, locationData, orderRef) => {
    try {
        const savedCoordinates = getSavedRecipientCoordinates(orderData.recipient);
        const destination = savedCoordinates ||
            (orderData.recipient?.address
                ? await geocodeShipperAddress(orderData.recipient.address).then(
                    ({ lat, long }) => ({ latitude: lat, longitude: long })
                )
                : null);
        if (!destination || getDistanceMeters(locationData, destination) >
            NEAR_ARRIVAL_DISTANCE_METERS) {
            return;
        }

        const notificationState = await orderRef
            .child('nearArrivalNotifiedAt')
            .transaction((currentValue) =>
                currentValue == null ? locationData.updatedAt : undefined
            );
        if (notificationState.committed) {
            void notifyCustomerOfNearArrival({ orderId, ...orderData });
        }
    } catch (error) {
        console.warn('Unable to evaluate near-arrival notification:', {
            orderId,
            code: error.code || 'NEAR_ARRIVAL_CHECK_FAILED'
        });
    }
};

const isRouteEligible = (order) => {
    const category = getOrderStatusCategory(order.status);
    const status = typeof order.status === 'string'
        ? order.status.trim().toLocaleLowerCase('vi')
        : '';
    return category === 'shipping' ||
        (category === 'pending' && ['đã xác nhận', 'processing'].includes(status));
};

const getVietnamDayStart = (timestamp) => {
    const date = new Date(timestamp + 7 * 60 * 60 * 1000);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) -
        7 * 60 * 60 * 1000;
};

// Cập nhật vị trí của shipper cho một đơn hàng
const updateShipperLocation = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { latitude, longitude } = req.body;

        if (!isValidCoordinate(latitude, -90, 90) ||
            !isValidCoordinate(longitude, -180, 180)) {
            return res.status(400).json({
                error: 'Vui lòng cung cấp vị trí (latitude và longitude)'
            });
        }

        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();

        if (!orderData) {
            return res.status(404).json({
                error: 'Không tìm thấy đơn hàng'
            });
        }

        // Kiểm tra xem shipper có được phân công cho đơn hàng này không
        if (!isOrderAssignedToShipper(orderData, req.user.idUser)) {
            return res.status(403).json({
                error: 'Bạn không được phân công cho đơn hàng này'
            });
        }
        if (await isDeliveryFailureLocked(orderId)) {
            return res.status(200).json({
                message: 'Tạm hoãn cập nhật GPS trong lúc lưu báo cáo sự cố',
                deferred: true
            });
        }

        // Cập nhật vị trí shipper
        await orderRef.update({
            shipperLocation: {
                latitude,
                longitude,
                updatedAt: Date.now()
            }
        });

        res.status(200).json({
            message: 'Đã cập nhật vị trí thành công'
        });
    } catch (error) {
        console.error('Error updating shipper location:', error);
        res.status(500).json({
            error: error.message || 'Không thể cập nhật vị trí'
        });
    }
};

const updateRecipientLocation = async (req, res) => {
    try {
        const { orderId } = req.params;
        const location = parseMapCoordinates(req.body?.latitude, req.body?.longitude);
        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();

        if (!orderData) {
            return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
        }
        if (!isOrderAssignedToShipper(orderData, req.user.idUser)) {
            return res.status(403).json({ error: 'Bạn không được phân công cho đơn hàng này' });
        }
        if (await isDeliveryFailureLocked(orderId)) {
            return res.status(409).json({
                error: 'Đang ghi nhận báo cáo sự cố cho đơn này. Vui lòng đợi hoàn tất.',
                code: 'DELIVERY_FAILURE_IN_PROGRESS'
            });
        }
        if (!isRouteEligible(orderData)) {
            return res.status(409).json({ error: 'Đơn hàng không còn trong ca giao hiện tại' });
        }

        await orderRef.child('recipient').update({
            latitude: location.latitude,
            longitude: location.longitude
        });

        return res.status(200).json({
            message: 'Đã lưu vị trí người nhận',
            location
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            error: error.message || 'Không thể lưu vị trí người nhận',
            code: error.code || 'RECIPIENT_LOCATION_UPDATE_FAILED'
        });
    }
};

// Cập nhật vị trí của shipper định kỳ (mỗi phút)
const updateShipperLocationPeriodic = async (req, res) => {
    try {
        // Handle both formats: {latitude, longitude} or {location: {lat, long}}
        let latitude, longitude;
        
        if (req.body.location) {
            // Format from client: {location: {lat, long}}
            latitude = req.body.location.lat;
            longitude = req.body.location.long;
        } else {
            // Original format: {latitude, longitude}
            latitude = req.body.latitude;
            longitude = req.body.longitude;
        }
        
        if (!isValidCoordinate(latitude, -90, 90) ||
            !isValidCoordinate(longitude, -180, 180)) {
            return res.status(400).json({
                error: 'Vui lòng cung cấp vị trí (latitude/lat và longitude/long)'
            });
        }

        // Lấy thông tin user từ middleware
        const shipperId = req.user.idUser;
        
        // Tạo dữ liệu vị trí
        const locationData = {
            latitude,
            longitude,
            updatedAt: Date.now()
        };
        
        // Không cần cập nhật vị trí hiện tại của shipper vào một đơn hàng cụ thể
        // vì chúng ta sẽ cập nhật cho tất cả các đơn hàng được gán cho shipper này
        
        // Cập nhật vị trí shipper cho tất cả các đơn hàng đang được shipper này giao
        const ordersRef = db.ref('orders');
        const snapshot = await ordersRef.once('value');
        const orders = snapshot.val();
        
        // Khởi tạo mảng để lưu các promise cập nhật vị trí
        const updatePromises = [];
        
        if (orders) {
            Object.entries(orders).forEach(([orderId, orderData]) => {
                if (isOrderAssignedToShipper(orderData, shipperId) &&
                    getOrderStatusCategory(orderData.status) === 'shipping') {
                    const orderRef = db.ref(`orders/${orderId}`);
                    updatePromises.push((async () => {
                        if (await isDeliveryFailureLocked(orderId)) return false;
                        await orderRef.update({
                            shipperLocation: {
                                latitude: locationData.latitude,
                                longitude: locationData.longitude,
                                updatedAt: locationData.updatedAt
                            }
                        });
                        void checkNearArrival(orderId, orderData, locationData, orderRef);
                        return true;
                    })());
                }
            });
            
        }

        // Trả về kết quả thành công
        const updateResults = await Promise.all(updatePromises);
        const updatedCount = updateResults.filter(Boolean).length;
        
        res.status(200).json({
            message: 'Đã cập nhật vị trí shipper thành công',
            updatedOrders: updatedCount,
            location: {
                latitude: locationData.latitude,
                longitude: locationData.longitude,
                updatedAt: locationData.updatedAt
            }
        });
    } catch (error) {
        console.error('Error updating shipper location:', error);
        res.status(500).json({
            error: error.message || 'Không thể cập nhật vị trí shipper'
        });
    }
};

// Lấy danh sách đơn hàng được phân công cho shipper
const getAssignedOrders = async (req, res) => {
    try {
        const ordersRef = db.ref('orders');
        const snapshot = await ordersRef.once('value');
        const orders = snapshot.val();

        if (!orders) {
            return res.status(200).json({
                orders: []
            });
        }

        // Lấy thông tin user từ bảng users
        const email = req.user.email;
        const encodedEmail = email.replace(/\./g, '_dot_').replace(/@/g, '_at_');
        const userRef = db.ref(`users/${encodedEmail}`);
        const userSnapshot = await userRef.once('value');
        const userData = userSnapshot.val();

        if (!userData || !userData.idUser) {
            return res.status(403).json({
                error: 'User information not found'
            });
        }
        const assignedOrders = Object.entries(orders)
            .filter(([, orderData]) => Number(orderData.shipperId) === Number(userData.idUser))
            .map(([orderId, orderData]) => ({
                orderId,
                ...orderData
            }));
        console.info('Loaded assigned shipper orders', {
            shipperId: userData.idUser,
            count: assignedOrders.length
        });
            
        res.status(200).json({
            orders: assignedOrders
        });
    } catch (error) {
        console.error('Error getting assigned orders:', error);
        res.status(500).json({
            error: error.message || 'Failed to get assigned orders'
        });
    }
};

const getShipperRoutePlan = async (req, res) => {
    try {
        const origin = parseMapCoordinates(req.body?.latitude, req.body?.longitude);
        const snapshot = await db.ref('orders').once('value');
        const allOrders = snapshot.val() || {};
        const assignedEntries = Object.entries(allOrders)
            .filter(([, order]) => isOrderAssignedToShipper(order, req.user.idUser));
        const activeEntries = assignedEntries.filter(([, order]) => isRouteEligible(order));
        const now = Date.now();
        const slaByOrderId = new Map(
            getOrderSlaInsights(activeEntries.map(([orderId, order]) => ({ orderId, ...order })), { now })
                .analyzedOrders
                .map((insight) => [insight.orderId, insight])
        );

        const geocodedStops = await Promise.all(activeEntries.map(async ([orderId, order]) => {
            const savedCoordinates = getSavedRecipientCoordinates(order.recipient);
            if (!savedCoordinates &&
                (typeof order.recipient?.address !== 'string' || !order.recipient.address.trim())) {
                return {
                    orderId,
                    orderName: order.orderName || 'Đơn hàng',
                    recipientAddress: order.recipient?.address || '',
                    error: 'Đơn hàng chưa có địa chỉ người nhận'
                };
            }

            try {
                const destination = savedCoordinates
                    ? {
                        lat: savedCoordinates.latitude,
                        long: savedCoordinates.longitude
                    }
                    : await geocodeShipperAddress(order.recipient.address);
                const insight = slaByOrderId.get(String(orderId));
                return {
                    orderId,
                    orderName: order.orderName || 'Đơn hàng',
                    status: order.status || 'Không rõ',
                    recipientAddress: order.recipient.address ||
                        `Vị trí ghim (${destination.lat.toFixed(5)}, ${destination.long.toFixed(5)})`,
                    location: { latitude: destination.lat, longitude: destination.long },
                    expectedDeliveryAt: insight?.expectedDeliveryAt || null,
                    riskLevel: insight?.riskLevel || 'unknown',
                    riskReason: insight?.riskReason || null
                };
            } catch (error) {
                return {
                    orderId,
                    orderName: order.orderName || 'Đơn hàng',
                    recipientAddress: order.recipient?.address || '',
                    error: error.message || 'Không thể xác định vị trí địa chỉ người nhận'
                };
            }
        }));

        const routableStops = geocodedStops.filter((stop) => stop.location);
        const suggestedStops = recommendRouteStops(origin, routableStops);
        const requestedOrderIds = req.body?.orderedOrderIds;
        if (requestedOrderIds !== undefined && !Array.isArray(requestedOrderIds)) {
            return res.status(400).json({
                error: 'Danh sách thứ tự điểm giao không hợp lệ',
                code: 'INVALID_ROUTE_ORDER'
            });
        }
        const isManualOrder = Array.isArray(requestedOrderIds);
        const orderedStops = isManualOrder
            ? orderRouteStops(suggestedStops, requestedOrderIds)
            : suggestedStops;

        const {
            stops,
            segments,
            totalDistanceMeters,
            totalDurationSeconds,
            routeFailure,
            routeStatus: calculatedRouteStatus
        } = await calculateRouteLegs(origin, orderedStops, getShipperDirections, now);

        const todayStart = getVietnamDayStart(now);
        const completedToday = assignedEntries.filter(([, order]) => {
            if (getOrderStatusCategory(order.status) !== 'completed') return false;
            const deliveredAtValue = order.deliveredAt ?? order.statusUpdatedAt;
            const deliveredAt = typeof deliveredAtValue === 'number'
                ? deliveredAtValue
                : Date.parse(String(deliveredAtValue ?? ''));
            return Number.isFinite(deliveredAt) && deliveredAt >= todayStart && deliveredAt <= now;
        }).length;
        const progressTotal = activeEntries.length + completedToday;
        const hasUnroutableStops = geocodedStops.some((stop) => !stop.location);
        const routeStatus = hasUnroutableStops && calculatedRouteStatus === 'complete'
            ? 'partial'
            : calculatedRouteStatus;
        const routeWarning = routeFailure
            ? routeFailure.code === 'ROUTE_NOT_FOUND'
                ? `Không tìm thấy đường đi phù hợp đến đơn #${routeFailure.orderId}. Các điểm giao vẫn được hiển thị; hãy kiểm tra vị trí ghim hoặc mở bản đồ để điều hướng.`
                : `Dịch vụ tính đường không phản hồi khi đến đơn #${routeFailure.orderId}. Các điểm giao vẫn được hiển thị; hãy thử lại sau.`
            : null;

        return res.status(200).json({
            generatedAt: new Date(now).toISOString(),
            routeMode: isManualOrder ? 'manual' : 'recommended',
            routeStatus,
            routeWarning,
            origin,
            stops,
            segments,
            unroutableStops: geocodedStops
                .filter((stop) => !stop.location)
                .map(({ orderId, orderName, recipientAddress, error }) => ({
                    orderId: String(orderId),
                    orderName,
                    recipientAddress,
                    error
                })),
            totalDistanceMeters,
            totalDurationSeconds,
            progress: {
                completed: completedToday,
                total: progressTotal,
                percent: progressTotal ? Math.round((completedToday / progressTotal) * 100) : 0
            }
        });
    } catch (error) {
        console.error('Error generating shipper route plan:', {
            code: error.code || 'SHIPPER_ROUTE_PLAN_FAILED',
            errorName: error instanceof Error ? error.name : 'UnknownError'
        });
        return res.status(error.statusCode || 502).json({
            error: error.message || 'Không thể lập tuyến giao hàng',
            code: error.code || 'SHIPPER_ROUTE_PLAN_FAILED'
        });
    }
};

// Cập nhật trạng thái đơn hàng
const updateOrderStatus = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { status, deliveryProofPhoto, deliveryOtp, deliveryProofLocation } = req.body || {};
        if (typeof status !== 'string' || !['Đang giao', 'Đã giao'].includes(status.trim())) {
            return res.status(400).json({
                error: 'Trạng thái đơn hàng không hợp lệ'
            });
        }
        const nextStatus = status.trim();

        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();

        if (!orderData) {
            return res.status(404).json({
                error: 'Order not found'
            });
        }

        // Lấy thông tin user từ bảng users
        const email = req.user.email;
        const encodedEmail = email.replace(/\./g, '_dot_').replace(/@/g, '_at_');
        const userRef = db.ref(`users/${encodedEmail}`);
        const userSnapshot = await userRef.once('value');
        const userData = userSnapshot.val();

        if (!userData || !userData.idUser) {
            return res.status(403).json({
                error: 'User information not found'
            });
        }

        // Kiểm tra xem đơn hàng có được phân công cho shipper với shipperId = idUser không
        if (!isOrderAssignedToShipper(orderData, userData.idUser)) {
            return res.status(403).json({
                error: 'You are not assigned to this order'
            });
        }
        if (await isDeliveryFailureLocked(orderId)) {
            return res.status(409).json({
                error: 'Đang ghi nhận báo cáo sự cố cho đơn này. Vui lòng đợi hoàn tất.',
                code: 'DELIVERY_FAILURE_IN_PROGRESS'
            });
        }

        const currentCategory = getOrderStatusCategory(orderData.status);
        if (nextStatus === 'Đang giao' && !['pending', 'shipping'].includes(currentCategory)) {
            return res.status(409).json({
                error: 'Đơn hàng không thể chuyển sang trạng thái đang giao'
            });
        }
        if (nextStatus === 'Đã giao' && currentCategory !== 'shipping') {
            return res.status(409).json({
                error: 'Chỉ có thể hoàn tất đơn hàng đang giao'
            });
        }

        const updatedAt = Date.now();
        const orderUpdate = {
            status: nextStatus,
            statusUpdatedAt: updatedAt
        };
        if (nextStatus === 'Đang giao' && !orderData.shippingStartedAt) {
            orderUpdate.shippingStartedAt = updatedAt;
        }

        if (nextStatus === 'Đã giao') {
            let expectedOtp;
            try {
                expectedOtp = createDeliveryOtp(orderId, orderData.createdAt);
            } catch (error) {
                return res.status(503).json({
                    error: error.message || 'Mã xác nhận giao hàng chưa được cấu hình',
                    code: error.code || 'DELIVERY_OTP_NOT_CONFIGURED'
                });
            }

            const attemptRef = db.ref(`deliveryOtpAttempts/${orderId}`);
            const attemptSnapshot = await attemptRef.once('value');
            const currentAttemptState = attemptSnapshot.val() || {};
            if (Number(currentAttemptState.lockedUntil) > Date.now()) {
                return res.status(429).json({
                    error: 'Đã nhập sai OTP nhiều lần. Vui lòng thử lại sau 10 phút.',
                    code: 'DELIVERY_OTP_LOCKED'
                });
            }
            if (!matchesDeliveryOtp(deliveryOtp, expectedOtp)) {
                const transaction = await attemptRef.transaction((currentState) => {
                    return recordDeliveryOtpFailure(currentState);
                });
                const nextAttemptState = transaction.snapshot.val() || {};
                if (Number(nextAttemptState.lockedUntil) > Date.now()) {
                    return res.status(429).json({
                        error: 'Đã nhập sai OTP 5 lần. Vui lòng thử lại sau 10 phút.',
                        code: 'DELIVERY_OTP_LOCKED'
                    });
                }
                return res.status(400).json({
                    error: 'Mã OTP không đúng',
                    code: 'INVALID_DELIVERY_OTP'
                });
            }

            let deliveryLocation;
            try {
                deliveryLocation = parseMapCoordinates(
                    deliveryProofLocation?.latitude,
                    deliveryProofLocation?.longitude
                );
            } catch (error) {
                return res.status(400).json({
                    error: 'Vui lòng bật GPS và ghi nhận vị trí giao hàng hợp lệ',
                    code: 'INVALID_DELIVERY_LOCATION'
                });
            }

            const savedDestination = getSavedRecipientCoordinates(orderData.recipient);
            if (!savedDestination &&
                (typeof orderData.recipient?.address !== 'string' || !orderData.recipient.address.trim())) {
                return res.status(422).json({
                    error: 'Đơn hàng chưa có địa chỉ nhận để xác minh GPS',
                    code: 'DELIVERY_DESTINATION_UNAVAILABLE'
                });
            }

            let destination;
            try {
                destination = await resolveRecipientCoordinates(orderData.recipient);
            } catch (error) {
                return res.status(error.statusCode || 502).json({
                    error: error.message || 'Không thể xác minh vị trí điểm giao hàng',
                    code: error.code || 'DELIVERY_DESTINATION_UNAVAILABLE'
                });
            }
            const distanceFromRecipientMeters = Math.round(getDistanceMeters(
                deliveryLocation,
                destination
            ));
            if (distanceFromRecipientMeters > DELIVERY_PROOF_GEOFENCE_METERS) {
                return res.status(422).json({
                    error: `Bạn cần ở trong phạm vi ${DELIVERY_PROOF_GEOFENCE_METERS} m của địa chỉ nhận để xác nhận giao hàng`,
                    code: 'DELIVERY_LOCATION_OUT_OF_RANGE',
                    distanceMeters: distanceFromRecipientMeters,
                    allowedDistanceMeters: DELIVERY_PROOF_GEOFENCE_METERS
                });
            }

            let parsedPhoto;
            try {
                parsedPhoto = parseImageDataUrl(deliveryProofPhoto, 5 * 1024 * 1024);
            } catch (error) {
                return res.status(400).json({
                    error: error.message || 'Vui lòng đính kèm ảnh xác nhận giao hàng'
                });
            }

            try {
                const photoUrl = await uploadCloudinaryImage({
                    ...parsedPhoto,
                    orderId,
                    photoIndex: 0,
                    uploadOptions: getDeliveryProofUploadOptions(orderId),
                    credentials: {
                        cloud_name: process.env.CLOUDINARY_CLOUD_NAME?.trim(),
                        api_key: process.env.CLOUDINARY_API_KEY?.trim(),
                        api_secret: process.env.CLOUDINARY_API_SECRET?.trim()
                    }
                });
                orderUpdate.deliveredAt = updatedAt;
                orderUpdate.deliveryProof = {
                    type: 'otp_photo_gps',
                    photoUrl,
                    capturedAt: new Date(updatedAt).toISOString(),
                    shipperId: userData.idUser,
                    otpVerifiedAt: new Date(updatedAt).toISOString(),
                    location: {
                        latitude: deliveryLocation.latitude,
                        longitude: deliveryLocation.longitude,
                        distanceFromRecipientMeters
                    }
                };
            } catch (error) {
                console.error('Delivery proof upload failed:', {
                    orderId,
                    code: error.code || 'DELIVERY_PROOF_UPLOAD_FAILED',
                    httpStatus: error.http_code || null,
                    errorName: error instanceof Error ? error.name : 'UnknownError'
                });
                return res.status(error.code === 'CLOUDINARY_NOT_CONFIGURED' ? 503 : 502).json({
                    error: 'Không thể lưu ảnh xác nhận giao hàng. Đơn hàng chưa được hoàn tất.'
                });
            }
        }

        if (await isDeliveryFailureLocked(orderId)) {
            return res.status(409).json({
                error: 'Đang ghi nhận báo cáo sự cố cho đơn này. Vui lòng đợi hoàn tất.',
                code: 'DELIVERY_FAILURE_IN_PROGRESS'
            });
        }

        await orderRef.update(orderUpdate);
        if (nextStatus === 'Đã giao') {
            try {
                await db.ref(`deliveryOtpAttempts/${orderId}`).remove();
            } catch (error) {
                console.error('Unable to clear delivery OTP attempts:', {
                    orderId,
                    code: error.code || 'OTP_ATTEMPT_CLEANUP_FAILED'
                });
            }
        }
        void notifyCustomerOfOrderStatus(orderData, nextStatus);
        void notifyAdminsOfOrderStatus(orderId, nextStatus);
        return res.status(200).json({
            message: 'Order status updated successfully',
            order: { ...orderData, ...orderUpdate }
        });
    } catch (error) {
        console.error('Error updating order status:', error);
        res.status(500).json({
            error: error.message || 'Failed to update order status'
        });
    }
};

const reportDeliveryFailure = async (req, res) => {
    let failureLockRef = null;
    let failureLockToken = null;
    try {
        const { orderId } = req.params;
        const { reason, note, failurePhoto } = req.body || {};
        const failureDetails = validateDeliveryFailure({ reason, note });
        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();

        if (!orderData) {
            return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
        }
        if (!isOrderAssignedToShipper(orderData, req.user.idUser)) {
            return res.status(403).json({ error: 'Bạn không được phân công cho đơn hàng này' });
        }
        if (getOrderStatusCategory(orderData.status) !== 'shipping') {
            return res.status(409).json({
                error: 'Chỉ có thể báo giao thất bại cho đơn đang giao'
            });
        }

        const failureRef = orderRef.child('deliveryFailures').push();
        const failureId = failureRef.key;
        let photoUrl = null;
        if (failurePhoto !== undefined && failurePhoto !== null && failurePhoto !== '') {
            let parsedPhoto;
            try {
                parsedPhoto = parseImageDataUrl(failurePhoto, 5 * 1024 * 1024);
            } catch (error) {
                return res.status(400).json({
                    error: error.message || 'Ảnh sự cố không hợp lệ',
                    code: error.code || 'INVALID_DELIVERY_FAILURE_PHOTO'
                });
            }

            try {
                photoUrl = await uploadCloudinaryImage({
                    ...parsedPhoto,
                    orderId,
                    photoIndex: 0,
                    uploadOptions: getDeliveryFailureUploadOptions(orderId, failureId),
                    credentials: {
                        cloud_name: process.env.CLOUDINARY_CLOUD_NAME?.trim(),
                        api_key: process.env.CLOUDINARY_API_KEY?.trim(),
                        api_secret: process.env.CLOUDINARY_API_SECRET?.trim()
                    }
                });
            } catch (error) {
                console.error('Delivery failure photo upload failed:', {
                    orderId,
                    code: error.code || 'DELIVERY_FAILURE_UPLOAD_FAILED',
                    errorName: error instanceof Error ? error.name : 'UnknownError'
                });
                return res.status(error.code === 'CLOUDINARY_NOT_CONFIGURED' ? 503 : 502).json({
                    error: 'Không thể lưu ảnh sự cố. Vui lòng thử lại.'
                });
            }
        }

        failureLockRef = db.ref(`deliveryFailureLocks/${orderId}`);
        failureLockToken = failureId;
        const acquiredLock = await acquireDeliveryFailureLock(failureLockRef, {
            shipperId: req.user.idUser,
            token: failureLockToken
        });
        if (!acquiredLock) {
            failureLockRef = null;
            failureLockToken = null;
            return res.status(409).json({
                error: 'Đang có báo cáo sự cố khác được ghi nhận cho đơn này. Vui lòng đợi rồi thử lại.',
                code: 'DELIVERY_FAILURE_IN_PROGRESS'
            });
        }

        const latestSnapshot = await orderRef.once('value');
        const latestOrder = latestSnapshot.val();
        if (!latestOrder) {
            return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
        }
        if (!isOrderAssignedToShipper(latestOrder, req.user.idUser)) {
            return res.status(409).json({
                error: 'Đơn đã được phân công lại. Danh sách đơn hàng đã được cập nhật.',
                code: 'ORDER_REASSIGNED'
            });
        }
        if (getOrderStatusCategory(latestOrder.status) !== 'shipping') {
            return res.status(409).json({
                error: `Đơn hiện không còn ở trạng thái đang giao (${latestOrder.status || 'không xác định'}). Danh sách đơn hàng đã được cập nhật.`,
                code: 'ORDER_STATUS_CHANGED'
            });
        }

        const failedAt = Date.now();
        const failure = {
            ...failureDetails,
            photoUrl,
            shipperId: req.user.idUser,
            createdAt: new Date(failedAt).toISOString()
        };
        const commitResult = await commitDeliveryFailureTransaction({
            orderRef,
            shipperId: req.user.idUser,
            failureId,
            failure,
            failedAt
        });
        if (commitResult.outcome === 'not_found') {
            return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
        }
        if (commitResult.outcome === 'reassigned') {
            return res.status(409).json({
                error: 'Đơn đã được phân công lại. Danh sách đơn hàng đã được cập nhật.',
                code: 'ORDER_REASSIGNED'
            });
        }
        if (commitResult.outcome === 'status_changed') {
            return res.status(409).json({
                error: `Đơn hiện không còn ở trạng thái đang giao (${commitResult.latestStatus || 'không xác định'}). Danh sách đơn hàng đã được cập nhật.`,
                code: 'ORDER_STATUS_CHANGED'
            });
        }
        if (commitResult.outcome === 'conflict') {
            console.warn('Delivery failure transaction could not commit after lock and retries:', {
                orderId,
                code: 'ORDER_STATE_CONFLICT',
                attempts: commitResult.attempts
            });
            return res.status(409).json({
                error: 'Đơn liên tục được cập nhật vị trí nên chưa ghi nhận được sự cố. Danh sách đã được làm mới, vui lòng gửi lại.',
                code: 'ORDER_STATE_CONFLICT'
            });
        }

        const committedOrder = commitResult.transaction.snapshot.val();
        void notifyCustomerOfOrderStatus(committedOrder, 'Giao thất bại');
        void notifyAdminsOfOrderStatus(orderId, 'Giao thất bại');
        return res.status(200).json({
            message: 'Đã ghi nhận sự cố giao hàng',
            failure
        });
    } catch (error) {
        return res.status(error.code?.startsWith('INVALID_DELIVERY_FAILURE_') ? 400 : 500).json({
            error: error.message || 'Không thể ghi nhận sự cố giao hàng',
            code: error.code || 'DELIVERY_FAILURE_REPORT_FAILED'
        });
    } finally {
        if (failureLockRef && failureLockToken) {
            try {
                await releaseDeliveryFailureLock(failureLockRef, failureLockToken);
            } catch (error) {
                console.error('Unable to release delivery failure lock:', {
                    orderId: req.params.orderId,
                    code: error.code || 'DELIVERY_FAILURE_LOCK_RELEASE_FAILED'
                });
            }
        }
    }
};

// Xem chi tiết đơn hàng
const getOrderDetails = async (req, res) => {
    try {
        const { orderId } = req.params;

        const orderRef = db.ref(`orders/${orderId}`);
        const snapshot = await orderRef.once('value');
        const orderData = snapshot.val();

        if (!orderData) {
            return res.status(404).json({
                error: 'Order not found'
            });
        }

        // Lấy thông tin user từ bảng users
        const email = req.user.email;
        const encodedEmail = email.replace(/\./g, '_dot_').replace(/@/g, '_at_');
        const userRef = db.ref(`users/${encodedEmail}`);
        const userSnapshot = await userRef.once('value');
        const userData = userSnapshot.val();

        if (!userData || !userData.idUser) {
            return res.status(403).json({
                error: 'User information not found'
            });
        }

        // Kiểm tra xem đơn hàng có được phân công cho shipper với shipperId = idUser không
        if (!isOrderAssignedToShipper(orderData, userData.idUser)) {
            return res.status(403).json({
                error: 'You are not assigned to this order'
            });
        }

        res.status(200).json({
            order: {
                orderId,
                ...orderData
            }
        });
    } catch (error) {
        console.error('Error getting order details:', error);
        res.status(500).json({
            error: error.message || 'Failed to get order details'
        });
    }
};

export {
    getAssignedOrders,
    getShipperRoutePlan,
    updateOrderStatus,
    reportDeliveryFailure,
    updateRecipientLocation,
    getOrderDetails,
    updateShipperLocation,
    updateShipperLocationPeriodic
};