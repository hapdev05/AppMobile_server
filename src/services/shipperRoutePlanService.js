import { getOrderStatusCategory } from '../utils/orderStatus.js';
import { getDistanceMeters } from './shipperMapService.js';

const getPriorityRank = (stop) => {
    if (getOrderStatusCategory(stop.status) === 'shipping') return 0;
    if (stop.riskLevel === 'overdue') return 1;
    if (stop.riskLevel === 'at_risk') return 2;
    if (stop.riskLevel === 'unknown') return 3;
    return 4;
};

const getRecommendationReason = (stop, priorityRank) => {
    if (priorityRank === 0) return 'Ưu tiên tiếp tục đơn đang giao';
    if (priorityRank === 1) return 'Ưu tiên vì đã quá hạn SLA';
    if (priorityRank === 2) return 'Ưu tiên vì đang gần hạn SLA';
    if (priorityRank === 3) return 'Thiếu dữ liệu thời gian để đánh giá SLA';
    return 'Đang trong hạn SLA; chọn theo khoảng cách gần nhất';
};

export const recommendRouteStops = (origin, stops) => {
    const remaining = [...stops];
    const orderedStops = [];
    let currentLocation = origin;

    while (remaining.length) {
        remaining.sort((left, right) => {
            const priorityDifference = getPriorityRank(left) - getPriorityRank(right);
            if (priorityDifference) return priorityDifference;
            return getDistanceMeters(currentLocation, left.location) -
                getDistanceMeters(currentLocation, right.location);
        });

        const stop = remaining.shift();
        const priorityRank = getPriorityRank(stop);
        orderedStops.push({
            ...stop,
            recommendationReason: getRecommendationReason(stop, priorityRank)
        });
        currentLocation = stop.location;
    }

    return orderedStops;
};

export const calculateRouteLegs = async (origin, orderedStops, getDirections, now = Date.now()) => {
    let currentLocation = origin;
    let cumulativeDurationSeconds = 0;
    let totalDistanceMeters = 0;
    let routeFailure = null;
    const segments = [];
    const stops = [];

    for (const stop of orderedStops) {
        let route = null;
        if (!routeFailure) {
            try {
                const directions = await getDirections(
                    currentLocation.latitude,
                    currentLocation.longitude,
                    stop.location.latitude,
                    stop.location.longitude
                );
                route = directions.routes.find((option) => option.recommended) || directions.routes[0];
                if (!route) {
                    routeFailure = { code: 'ROUTE_NOT_FOUND', orderId: String(stop.orderId) };
                }
            } catch (error) {
                if (![
                    'ROUTE_NOT_FOUND',
                    'MAP_PROVIDER_UNAVAILABLE',
                    'MAP_PROVIDER_RATE_LIMITED',
                    'MAP_PROVIDER_ERROR'
                ].includes(error.code)) {
                    throw error;
                }
                routeFailure = { code: error.code, orderId: String(stop.orderId) };
            }

            if (routeFailure) {
                console.warn('Shipper route leg unavailable', routeFailure);
            }
        }

        if (route) {
            cumulativeDurationSeconds += route.durationSeconds;
            totalDistanceMeters += route.distanceMeters;
            segments.push({
                toOrderId: String(stop.orderId),
                distanceMeters: route.distanceMeters,
                durationSeconds: route.durationSeconds,
                polylines: route.polylines
            });
            currentLocation = stop.location;
        }

        stops.push({
            orderId: String(stop.orderId),
            orderName: stop.orderName,
            status: stop.status,
            recipientAddress: stop.recipientAddress,
            location: stop.location,
            distanceFromPreviousMeters: route?.distanceMeters ?? null,
            durationFromPreviousSeconds: route?.durationSeconds ?? null,
            estimatedArrival: route
                ? new Date(now + cumulativeDurationSeconds * 1000).toISOString()
                : null,
            routeAvailable: Boolean(route),
            expectedDeliveryAt: stop.expectedDeliveryAt,
            riskLevel: stop.riskLevel,
            riskReason: stop.riskReason,
            recommendationReason: stop.recommendationReason
        });
    }

    return {
        stops,
        segments,
        totalDistanceMeters,
        totalDurationSeconds: cumulativeDurationSeconds,
        routeFailure,
        routeStatus: routeFailure
            ? (segments.length ? 'partial' : 'unavailable')
            : 'complete'
    };
};

export const orderRouteStops = (stops, orderedIds) => {
    if (!Array.isArray(orderedIds) || orderedIds.length !== stops.length) {
        throw Object.assign(new Error('Thứ tự điểm giao không hợp lệ. Vui lòng tải lại tuyến.'), {
            statusCode: 400,
            code: 'INVALID_ROUTE_ORDER'
        });
    }

    const byId = new Map(stops.map((stop) => [String(stop.orderId), stop]));
    const normalizedIds = orderedIds.map(String);
    if (new Set(normalizedIds).size !== stops.length ||
        normalizedIds.some((orderId) => !byId.has(orderId))) {
        throw Object.assign(new Error('Danh sách điểm giao đã thay đổi. Vui lòng tải lại tuyến.'), {
            statusCode: 409,
            code: 'STALE_ROUTE_ORDER'
        });
    }

    return normalizedIds.map((orderId) => ({
        ...byId.get(orderId),
        recommendationReason: 'Thứ tự do shipper chọn'
    }));
};
